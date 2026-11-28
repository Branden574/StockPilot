import 'server-only';

import { createHash } from 'node:crypto';

import { headers as currentHeaders } from 'next/headers';

import { reportError } from '@/lib/error-reporter';
import { sniffNeedsMoreBytes } from '@/lib/image-signature';
import {
  fetchObjectWhole,
  fetchObjectWindow,
  STORAGE_WHOLE_READ_LIMIT_MS,
  type PrefixCapableBucket,
  type StorageReadTimedOut,
} from '@/lib/storage-object-prefix';
import {
  settleInTime,
  stepTimeLimit,
  STORAGE_STEP_LIMIT_MS,
  UPLOAD_CHECK_BUDGET_MS,
  withStorageDeadline,
} from '@/lib/storage-steps';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  inspectUpload,
  inspectUploadPrefix,
  MIME_FOR_UPLOAD_KIND,
  sniffUploadKind,
  type UploadInspection,
  type UploadInspectOptions,
  type UploadKind,
  type UploadRefusalFamily,
} from '@/lib/upload-inspect';

import { audit } from '@/server/services/audit';
import type { ServiceContext } from '@/server/services/context';

import {
  HELD_UPLOAD_BUCKET_OF,
  HELD_UPLOAD_CONTENT_TYPE,
  HELD_UPLOAD_LIMITS,
  HELD_UPLOAD_REASON_OF_FAMILY,
  HELD_UPLOADS_BUCKET,
  heldSurfaceOfObject,
  heldUploadKeptKey,
  isHeldUploadFamily,
  isHeldUploadSurface,
  isLowerUuid,
  type HeldUploadSurface,
} from '@stockpilot/core';

import { recordSecurityEvent, type SecurityEventHeaders } from './events';

/**
 * EVERY UPLOAD PATH'S ONE CHECK (part 6 of the security tools, stage 6a).
 *
 * A file that comes in, through our server or straight to storage and then
 * through a finalize, is read here by the app's own file checks
 * (lib/upload-inspect.ts: the sniffers, the scanner, the container and text
 * rules). On a refusal this module records ONE security event and hands back
 * one of three plain sentences for the person (refused by our checks, could
 * not be checked, not a kind of file this place takes), none of which says
 * what the check looks for (lab walk 5, F3). An EMPTY file is not a refused
 * file: it is answered with a fourth sentence and records nothing (lab walk
 * 5, F1, for a stored object; lab walk 6, W6-F1, for bytes in hand):
 *   - category malware, outcome blocked;
 *   - the reason is the verdict's family, one of four, each written out as a
 *     literal below: upload_wrong_type, upload_active_content,
 *     upload_hidden_file, upload_could_not_check; or, for a stored object a
 *     record the organization already has still points at (so it is kept),
 *     upload_refused_in_use, outcome flagged: the file is refused, and is
 *     still there;
 *   - the organization of the caller's server-built context when there is one
 *     (each call site's source of it is pinned by
 *     upload-checks.registry.guard.test.ts: never a value a request carried);
 *   - the source: the phone when the request came with a bearer token, else
 *     the website;
 *   - NEVER a file name, a path, a byte of the file, or the scanner's operator
 *     detail: the record has no column for them, and nothing here passes one.
 *
 * A RECORDER FAILURE CHANGES NO ANSWER. The verdict is reached before anything
 * is recorded, the recording is inside its own try, and a clean file records
 * nothing at all: so a failed record can neither accept a refused file nor
 * refuse a clean one.
 *
 * A FILE NOBODY SENT is not an upload: a cover picture the server fetched
 * itself is checked the same way and left out when refused, with nothing
 * recorded (`notRecorded: 'server_fetched_cover'`, which only books-import.ts
 * passes: the registry guard pins it).
 *
 * A CLEAN FILE BEHAVES EXACTLY AS BEFORE. Nothing here changes a byte that is
 * stored; the callers keep every permission check, limit and sentence they
 * had, and pass their own sentence for a file of the wrong type.
 *
 * HELD, NOT DELETED (stage 6b, migration 0483, CONTRACT section 3). A STORED
 * object refused with one of the four verdict families, once the look says
 * no record names it (the objects 6a would delete, and only those), is kept
 * in the private bucket `held-uploads` for the platform console, in THE
 * ORDER the contract gives: the whole object is read first (bounded by its
 * stated size and 25 MiB, inside the finalize's one deadline); then
 * held_upload_record; then the original is deleted exactly as before (one
 * removal, one audit line); then the bytes are written to the held key,
 * declared application/octet-stream, with upsert false. Anything else is
 * 6a's removal, unchanged: a too large, empty or path refusal; a surface
 * that is not stored; a read that fails or is short; any refusal word of the
 * record (a cap, held_other, an argument); any error it raises; too little
 * time left. "Already exists" on the held write is done only when the record
 * answered already_held (the same hold again); otherwise what is there is
 * left and the write counts as failed. The person's answer, sentence and
 * security event do not change; the audit line counts the held copies.
 * Never a file name or a typed path: the key is kept only in its surface's
 * strict form (core heldUploadKeptKey), and the object is named to the
 * database only by the SHA-256 of "<bucket>/<key>".
 *
 * RELEASE's bytes (stage 6b, CONTRACT section 4) are handled here too, next
 * to the check that judged them: the held copy read back, checked again
 * with this module's verdict (recording nothing), put back with upsert false,
 * compared by size and SHA-256 before anything at the original key is called
 * this release's own (W3) or taken away again (W4). The console module
 * (server/services/platform/held-uploads.ts) holds the claims.
 *
 * Every storage step has its own time limit and, inside a finalize, no more
 * than the check's one deadline has left. storage-js takes no signal for an
 * upload, a removal or an object's record, so those are raced (settleInTime
 * aborts the step's own controller when it ends and nothing awaits a
 * cancel); a download and a list pass the step's own signal, which also
 * keeps Next's fetch from teeing the body (lib/storage-steps.ts, R3-6).
 *
 * Server code only: `import 'server-only'` and never 'use server'
 * (server/security/events.guard.test.ts lists these functions).
 */

/** Which upload path is asking: for the registry and for reading the code, never recorded. */
export type UploadSurface =
  | 'item_photo'
  | 'item_photo_thumb'
  | 'book_cover'
  | 'avatar'
  | 'org_logo'
  | 'support_screenshot'
  | 'maintenance_photo'
  | 'exception_evidence'
  | 'procedure_video'
  | 'procedure_poster'
  | 'po_import_file'
  | 'po_scan'
  | 'po_attachment'
  | 'order_attachment'
  | 'cycle_count_scan'
  | 'size_count_scan'
  | 'size_count_training'
  | 'identify_photo'
  | 'isbn_file'
  | 'order_signature';

export interface UploadCheckInput extends UploadInspectOptions {
  surface: UploadSurface;
  /**
   * The organization of the caller's server-built context (ctx.organizationId,
   * or the order a signature link resolved to on the server), or null.
   */
  organizationId: string | null;
  /** The request's headers, when the caller has them; else the request's own are read. */
  headers?: SecurityEventHeaders | null;
  /**
   * The path's own sentence for a file that is not a kind it takes, as it
   * always answered. Only for that: a sentence for any other refusal is one
   * of this module's three.
   */
  wrongTypeMessage?: string;
  /**
   * Set only for a file no person sent (a cover picture the server fetched
   * itself): a refusal is answered as usual and recorded nowhere.
   */
  notRecorded?: 'server_fetched_cover';
}

export type UploadCheckResult =
  | { ok: true; kind: UploadKind; mime: string; width: number | null; height: number | null }
  /**
   * `family` null: an empty file, which gets no verdict and records nothing
   * (lab walk 6, W6-F1); its message is UPLOAD_EMPTY_MESSAGE.
   */
  | { ok: false; family: UploadRefusalFamily | null; message: string };

/*
 * THE SENTENCES A PERSON IS TOLD (lab walk 5, F3). Three for a refusal, and
 * none says what the check looks for, so none helps anyone shape a file until
 * it passes: which rule refused a file stays in the security event's reason,
 * for admins and the console. A fourth for an empty file, which is not a
 * refusal. Each says what to do next.
 */

/** A file our checks refused (something inside it, or something hidden after it). */
export const UPLOAD_REFUSED_MESSAGE =
  'This file did not pass our checks, so it was not added. Try exporting or saving the file again, or send it another way.';

/**
 * A file that could not be checked: the check could not finish it, or
 * storage did not answer in time. Refused; the person is told to try again.
 */
export const UPLOAD_NOT_CHECKED_MESSAGE =
  'We could not check this file, so it was not added. Try again in a moment. If it happens again, save a new copy of the file (for a PDF, use Print to PDF) and upload that.';

/** A file that is not a kind this place takes, when a path has no sentence of its own for that. */
export const UPLOAD_WRONG_TYPE_MESSAGE = 'This kind of file cannot be added here. Choose a different file.';

/**
 * An empty file, on every path: a stored object (lab walk 5, F1) and bytes in
 * hand (a multipart body, base64, a data URL: lab walk 6, W6-F1). Not a
 * refusal: no verdict, and nothing is recorded (an empty file carries nothing).
 */
export const UPLOAD_EMPTY_MESSAGE = 'This file is empty. Choose the file again and upload it.';

/** The sentence for a refusal of a family, for this path. */
function messageFor(family: UploadRefusalFamily, input: UploadCheckInput): string {
  if (family === 'wrong_type') return input.wrongTypeMessage ?? UPLOAD_WRONG_TYPE_MESSAGE;
  if (family === 'could_not_check') return UPLOAD_NOT_CHECKED_MESSAGE;
  return UPLOAD_REFUSED_MESSAGE;
}

async function headersOfThisRequest(): Promise<SecurityEventHeaders | null> {
  try {
    return await currentHeaders();
  } catch {
    return null;
  }
}

/** The phone app sends its own bearer token; the website sends none. */
function sourceOf(headers: SecurityEventHeaders | null): 'web' | 'phone' {
  const auth = headers?.get('authorization') ?? '';
  return /^Bearer\s+\S/i.test(auth) ? 'phone' : 'web';
}

/**
 * The one event of a refusal. Never throws; never awaited past the buffer
 * (recordSecurityEvent returns once the event is in it).
 */
async function recordRefusal(
  family: UploadRefusalFamily | 'in_use',
  organizationId: string | null,
  given: SecurityEventHeaders | null | undefined,
): Promise<void> {
  try {
    const headers = given ?? (await headersOfThisRequest());
    const source = sourceOf(headers);
    if (family === 'in_use') {
      // Refused, and kept: a record the organization already has still points
      // at this object. Flagged, not blocked: the file is still there.
      await recordSecurityEvent(
        { category: 'malware', outcome: 'flagged', reason: 'upload_refused_in_use', source, organizationId },
        headers,
      );
    } else if (family === 'wrong_type') {
      await recordSecurityEvent(
        { category: 'malware', outcome: 'blocked', reason: 'upload_wrong_type', source, organizationId },
        headers,
      );
    } else if (family === 'active_content') {
      await recordSecurityEvent(
        { category: 'malware', outcome: 'blocked', reason: 'upload_active_content', source, organizationId },
        headers,
      );
    } else if (family === 'hidden_file') {
      await recordSecurityEvent(
        { category: 'malware', outcome: 'blocked', reason: 'upload_hidden_file', source, organizationId },
        headers,
      );
    } else {
      await recordSecurityEvent(
        { category: 'malware', outcome: 'blocked', reason: 'upload_could_not_check', source, organizationId },
        headers,
      );
    }
  } catch {
    // Never the caller's problem: the refusal stands whether or not it was counted.
  }
}

/** The answer to a verdict: a refusal always has its family. */
type JudgedResult =
  | Extract<UploadCheckResult, { ok: true }>
  | { ok: false; family: UploadRefusalFamily; message: string };

/** The answer to a verdict, with nothing recorded yet. */
function judged(inspection: UploadInspection, input: UploadCheckInput): JudgedResult {
  if (inspection.ok) {
    return {
      ok: true,
      kind: inspection.kind,
      mime: inspection.mime,
      width: inspection.width,
      height: inspection.height,
    };
  }
  return {
    ok: false,
    family: inspection.family,
    message: messageFor(inspection.family, input),
  };
}

async function answer(inspection: UploadInspection, input: UploadCheckInput): Promise<UploadCheckResult> {
  const result = judged(inspection, input);
  if (!result.ok && input.notRecorded !== 'server_fetched_cover') {
    await recordRefusal(result.family, input.organizationId, input.headers);
  }
  return result;
}

/**
 * The check of a WHOLE file whose bytes are in hand (a multipart body, a
 * base64 body, a download, a fetched cover): its kind from its bytes, and the
 * check that kind has. One event on a refusal. An empty file is answered at
 * once with UPLOAD_EMPTY_MESSAGE and records nothing (lab walk 6, W6-F1).
 */
export async function checkUploadBytes(
  bytes: Uint8Array,
  input: UploadCheckInput,
): Promise<UploadCheckResult> {
  if (bytes.byteLength === 0) return { ok: false, family: null, message: UPLOAD_EMPTY_MESSAGE };
  return answer(inspectUpload(bytes, input), input);
}

/**
 * The first look at a file's LEADING bytes, before a finalize reads it whole
 * (images, PDF, video containers): a fake is refused before a large read.
 * One event on a refusal. A file that passes still needs checkUploadBytes on
 * the whole, except a video, whose check is its signature.
 */
export async function checkUploadPrefix(
  prefix: Uint8Array,
  input: UploadCheckInput,
): Promise<UploadCheckResult> {
  return answer(inspectUploadPrefix(prefix, input), input);
}

/** The storage calls a stored-object check makes, stated structurally. */
export type StoredUploadBucket = PrefixCapableBucket & {
  remove(paths: string[]): Promise<unknown>;
};

export type StoredUploadResult =
  | {
      ok: true;
      kind: UploadKind;
      mime: string;
      width: number | null;
      height: number | null;
      /** The whole object as it was checked (a video: its leading window). */
      bytes: Uint8Array;
    }
  /**
   * `family` null: no verdict is given (the object could not be read, is
   * empty or over the path's size ceiling, or the check could not finish in
   * time). `absent`: it could not be read at all (never uploaded, or already
   * gone), so nothing was removed either; a path whose object is optional (an
   * item photo's thumbnail) reads that as "none".
   */
  | { ok: false; family: UploadRefusalFamily | null; message: string; absent?: true };

/**
 * Why a refused upload's objects were removed, for the audit line: the
 * check's family, an object over its path's ceiling, or a refusal of the
 * path's own (a limit, a cap, a failed re-encode).
 */
export type UploadRemovalWhy = UploadRefusalFamily | 'too_large' | 'empty' | 'path_refusal';

/** Who a removal is written to the audit log as: the caller's own context. */
export interface UploadRemovedBy {
  organizationId: string;
  userId: string;
}

export interface StoredUploadInput extends UploadCheckInput {
  /**
   * The largest object this path takes, in bytes (its bucket's own cap,
   * lib/upload-size-limits.ts). A larger one is refused from the size storage
   * states, before any of its body is read, and nothing past this is ever
   * read.
   */
  maxBytes: number;
  /** The path's own sentence for an object over `maxBytes`. */
  tooLargeMessage?: string;
  /** Every object of this upload to remove on a refusal (the file, and its thumbnail or poster). */
  removeOnRefusal: readonly string[];
  /**
   * Asked before anything is removed: true when a record (this one recorded
   * already, or another) still names one of these objects. Then nothing is
   * removed. A look that fails keeps them too, and one that does not answer
   * in time (STORAGE_STEP_LIMIT_MS, or what the check has left) keeps them
   * and makes the answer "could not be checked".
   */
  stillNamed: (paths: readonly string[]) => Promise<boolean>;
  /** Who removed it: every removal writes one audit line. */
  removedBy: UploadRemovedBy;
  /** The path's own sentence for an object that could not be read. */
  unreadableMessage: string;
}

/** The sentence for an object over its path's ceiling, when the path has none of its own. */
export const UPLOAD_TOO_LARGE_MESSAGE = 'This file is too large to upload. Pick a smaller one.';

/**
 * A storage read past its time limit (lib/storage-object-prefix.ts). Checked
 * by shape here, not with that module's own function, so that the many tests
 * that stand in for that module need not stand in for this too.
 */
function readTimedOut(value: unknown): value is StorageReadTimedOut {
  return typeof value === 'object' && value !== null && (value as { timedOut?: unknown }).timedOut === true;
}

/**
 * The answer when a step did not answer in time, or the check's one deadline
 * passed: refused as "could not be checked". When that was a read, nothing
 * was judged, so nothing is removed and no event is recorded (a slow storage
 * is not a file anyone sent); the object stays as an upload that never
 * finished. When it was the look before a removal, the objects are kept, as
 * for a look that fails.
 */
function notChecked(): StoredUploadResult {
  return { ok: false, family: null, message: UPLOAD_NOT_CHECKED_MESSAGE };
}

/** True when a refusal's look for a record did not answer in time: nothing was removed. */
function lookTimedOut(outcome: UploadRemovalOutcome | null): boolean {
  return outcome?.done === 'kept' && outcome.lookTimedOut === true;
}

/**
 * An empty object, refused from its size before anything else (lab walk 5,
 * F1): removed like one over the ceiling, with its audit line, and no event
 * (an empty file carries nothing).
 */
async function refuseEmpty(store: StoredUploadBucket, input: StoredUploadInput): Promise<StoredUploadResult> {
  const outcome = await removeRefused(store, input, 'empty');
  if (lookTimedOut(outcome)) return notChecked();
  return { ok: false, family: null, message: UPLOAD_EMPTY_MESSAGE };
}

/** An object over the path's ceiling, refused from its size: removed, with its audit line, and no event. */
async function refuseTooLarge(store: StoredUploadBucket, input: StoredUploadInput): Promise<StoredUploadResult> {
  const outcome = await removeRefused(store, input, 'too_large');
  if (lookTimedOut(outcome)) return notChecked();
  return { ok: false, family: null, message: input.tooLargeMessage ?? UPLOAD_TOO_LARGE_MESSAGE };
}

/**
 * What became of a refused upload's objects: removed (storage listed them as
 * deleted), kept (a record still names one, or that look failed or did not
 * answer in time: `lookTimedOut`), or a removal storage did not confirm (its
 * error's code, "timed_out" when it did not answer in time, or
 * "nothing_removed" when it answered with no object deleted).
 */
export type UploadRemovalOutcome =
  | { done: 'removed'; objects: number }
  | { done: 'kept'; objects: number; because: 'still_named' | 'look_failed'; lookTimedOut?: true }
  | { done: 'removal_failed'; objects: number; code: string };

/** A storage error's own code, as a short token (never its message, which can name the object). */
function storageErrorCode(error: unknown): string {
  const e = (error ?? {}) as { statusCode?: unknown; status?: unknown; name?: unknown };
  const raw =
    typeof e.statusCode === 'string' && e.statusCode
      ? e.statusCode
      : typeof e.status === 'number'
        ? String(e.status)
        : typeof e.name === 'string'
          ? e.name
          : '';
  return /^[A-Za-z0-9_.-]{1,40}$/.test(raw) ? raw : 'storage_error';
}

/**
 * Removes the objects and writes the one audit line of what storage
 * answered: "removed" only when storage lists the objects it deleted (an
 * answer with none, as a storage rule that matches nothing gives, an error,
 * or no answer within STORAGE_STEP_LIMIT_MS or what the check has left, is a
 * removal that failed). Best-effort on purpose (the rule of
 * upload-verification.ts): a failed cleanup must not turn "this file was
 * refused" into an internal error.
 */
export async function removeAndAudit(
  store: { remove(paths: string[]): Promise<unknown> },
  paths: readonly string[],
  surface: UploadSurface,
  why: UploadRemovalWhy,
  by: UploadRemovedBy,
): Promise<UploadRemovalOutcome> {
  const outcome = await removeObjects(store, paths);
  await auditRemoval(surface, why, outcome, by);
  return outcome;
}

/** The removal itself, as storage answered it (removeAndAudit's first half; no audit line). */
async function removeObjects(
  store: { remove(paths: string[]): Promise<unknown> },
  paths: readonly string[],
): Promise<UploadRemovalOutcome> {
  const removal = await settleInTime(STORAGE_STEP_LIMIT_MS, () => store.remove([...paths]));
  if (readTimedOut(removal)) return { done: 'removal_failed', objects: paths.length, code: 'timed_out' };
  if (!removal.answered) {
    return { done: 'removal_failed', objects: paths.length, code: storageErrorCode(removal.error) };
  }
  const answered = removal.value as { data?: unknown; error?: unknown } | null | undefined;
  if (answered?.error) {
    return { done: 'removal_failed', objects: paths.length, code: storageErrorCode(answered.error) };
  }
  if (Array.isArray(answered?.data) && answered.data.length > 0) {
    return { done: 'removed', objects: answered.data.length };
  }
  return { done: 'removal_failed', objects: paths.length, code: 'nothing_removed' };
}

/**
 * The removal of a refused upload's objects. Never while a record names one
 * of them (the look first; a failed look keeps them), always with one audit
 * line naming who, why and what was done (never a path or a name). After a
 * look that clears them, a refusal of the check's own is held where the
 * contract holds it (holdOrRemoveRefused), and removed as before otherwise.
 */
async function removeRefused(
  store: StoredUploadBucket,
  input: StoredUploadInput,
  why: UploadRemovalWhy,
  inHand: HeldBytesInHand | null = null,
): Promise<UploadRemovalOutcome | null> {
  return removeUnlessNamed(
    store,
    input.removeOnRefusal,
    input.stillNamed,
    input.surface,
    why,
    input.removedBy,
    (paths) => holdOrRemoveRefused(store, paths, input.surface, why, input.removedBy, inHand, input.pdfHeader),
  );
}

/**
 * The same removal for a path that refuses a file on a rule of its own
 * (the logo's pixel limit): the look first, then the removal, and one audit
 * line either way. Null when there was nothing to remove. The look has the
 * step limit (or what the check has left): one that does not answer in time
 * keeps the objects, like one that fails. `remove` is what is done once the
 * look clears them: removeAndAudit, or (for a check's own refusal of a
 * stored upload) holdOrRemoveRefused.
 */
export async function removeUnlessNamed(
  store: { remove(paths: string[]): Promise<unknown> },
  objects: readonly string[],
  stillNamed: (paths: readonly string[]) => Promise<boolean>,
  surface: UploadSurface,
  why: UploadRemovalWhy,
  by: UploadRemovedBy,
  remove?: (paths: readonly string[]) => Promise<UploadRemovalOutcome>,
): Promise<UploadRemovalOutcome | null> {
  const paths = [...new Set(objects)];
  if (paths.length === 0) return null;
  const look = await settleInTime(STORAGE_STEP_LIMIT_MS, () => stillNamed(paths));
  let kept: UploadRemovalOutcome | null = null;
  if (readTimedOut(look)) {
    kept = { done: 'kept', objects: paths.length, because: 'look_failed', lookTimedOut: true };
  } else if (!look.answered) {
    kept = { done: 'kept', objects: paths.length, because: 'look_failed' };
  } else if (look.value) {
    kept = { done: 'kept', objects: paths.length, because: 'still_named' };
  }
  if (kept) {
    await auditRemoval(surface, why, kept, by);
    return kept;
  }
  return remove ? remove(paths) : removeAndAudit(store, paths, surface, why, by);
}

/**
 * The one audit line of what was done with a refused upload's objects: the
 * surface, the kind of refusal, how many objects, and why they were kept or
 * the storage error's code; and, when any was held (stage 6b), how many held
 * copies were written. Never a path or a name.
 */
export async function auditRemoval(
  surface: UploadSurface,
  why: UploadRemovalWhy,
  outcome: UploadRemovalOutcome,
  by: UploadRemovedBy,
  held = 0,
): Promise<void> {
  try {
    const ctx = { organizationId: by.organizationId, userId: by.userId } as ServiceContext;
    const heldExtra = held > 0 ? { held } : {};
    if (outcome.done === 'removed') {
      await audit(
        {
          event: 'security.upload_refused_removed',
          entityType: 'upload',
          entityId: null,
          extra: { surface, why, objects: outcome.objects, ...heldExtra },
        },
        ctx,
      );
    } else if (outcome.done === 'kept') {
      await audit(
        {
          event: 'security.upload_refused_kept',
          entityType: 'upload',
          entityId: null,
          extra: { surface, why, objects: outcome.objects, because: outcome.because },
        },
        ctx,
      );
    } else {
      await audit(
        {
          event: 'security.upload_refused_removal_failed',
          entityType: 'upload',
          entityId: null,
          extra: { surface, why, objects: outcome.objects, code: outcome.code, ...heldExtra },
        },
        ctx,
      );
    }
  } catch {
    // audit() never rejects; this is belt and braces.
  }
}

/**
 * A refusal of a stored upload's verdict: the look and the removal first,
 * then its one event, in the words of what was done (a file a record still
 * points at is kept, and its event says so). A look that does not answer in
 * time keeps the objects and records the ordinary event, as a look that
 * fails does, and the person is told the file could not be checked.
 */
async function refuseStored(
  store: StoredUploadBucket,
  input: StoredUploadInput,
  inspection: Extract<UploadInspection, { ok: false }>,
  inHand: HeldBytesInHand,
): Promise<StoredUploadResult> {
  const outcome = await removeRefused(store, input, inspection.family, inHand);
  const inUse = outcome?.done === 'kept' && outcome.because === 'still_named';
  await recordRefusal(inUse ? 'in_use' : inspection.family, input.organizationId, input.headers);
  if (lookTimedOut(outcome)) return notChecked();
  return {
    ok: false,
    family: inspection.family,
    message: messageFor(inspection.family, input),
  };
}

/** A window an image sniff cannot decide (a JPEG whose frame header sits past it). */
function windowUndecided(head: { prefix: Uint8Array; totalSize: number }): boolean {
  return head.totalSize > head.prefix.byteLength && sniffNeedsMoreBytes(head.prefix);
}

/**
 * THE FINALIZE CHECK of an object a client put in storage. The leading
 * window first, with the size storage states: an object over the path's
 * ceiling is refused and removed before any of its body is read, and a fake
 * is refused from the window when the window decides. Then the whole object,
 * at most the ceiling and exactly the stated size (a short or failed read is
 * "could not be read": nothing judged, recorded or removed). On a refusal the
 * upload's objects are removed (never while a record names one) and one event
 * is recorded. An empty object is refused from its size at once (removed, no
 * event), and a storage read past its time limit is "could not be checked"
 * (refused; nothing judged, removed or recorded).
 *
 * ONE DEADLINE (review round 3): every step of one call (the size, the
 * signed link, the window, the whole read, the look, the removal) shares
 * UPLOAD_CHECK_BUDGET_MS on top of its own limit, and the call answers
 * "could not be checked" when that is spent.
 */
export async function checkStoredUpload(
  store: StoredUploadBucket,
  path: string,
  input: StoredUploadInput,
): Promise<StoredUploadResult> {
  return withStorageDeadline(UPLOAD_CHECK_BUDGET_MS, () => storedUploadVerdict(store, path, input), notChecked);
}

/** checkStoredUpload's steps, inside its one deadline. */
async function storedUploadVerdict(
  store: StoredUploadBucket,
  path: string,
  input: StoredUploadInput,
): Promise<StoredUploadResult> {
  const head = await fetchObjectWindow(store, path, fetch, { maxTotalBytes: input.maxBytes });
  if (readTimedOut(head)) return notChecked();
  if (!head) return { ok: false, family: null, message: input.unreadableMessage, absent: true };
  if (head.overLimit) return refuseTooLarge(store, input);
  if (head.totalSize === 0) return refuseEmpty(store, input);
  // What a hold of this object starts from (stage 6b): its size, and its
  // bytes when the window already is the whole of it.
  const windowInHand: HeldBytesInHand = {
    path,
    size: head.totalSize,
    bytes: head.prefix.byteLength === head.totalSize ? head.prefix : null,
  };
  const prefixKinds = input.accept.filter((k) => k !== 'text' && k !== 'docx' && k !== 'xlsx');
  if (prefixKinds.length === input.accept.length && !windowUndecided(head)) {
    const first = inspectUploadPrefix(head.prefix, input);
    if (!first.ok) return refuseStored(store, input, first, windowInHand);
  }
  const whole =
    head.totalSize > head.prefix.byteLength
      ? await fetchObjectWhole(store, path, head.totalSize)
      : head.prefix;
  if (readTimedOut(whole)) return notChecked();
  if (!whole || whole.byteLength !== head.totalSize) {
    // Readable a moment ago, not now: nothing judged, so nothing removed or
    // recorded. The person is asked to try again.
    return { ok: false, family: null, message: input.unreadableMessage };
  }
  const verdict = inspectUpload(whole, input);
  if (!verdict.ok) return refuseStored(store, input, verdict, { path, size: head.totalSize, bytes: whole });
  const clean = judged(verdict, input);
  return clean.ok ? { ...clean, bytes: whole } : clean;
}

/**
 * THE FINALIZE CHECK of a stored video: its size from storage and its
 * container's signature from the leading window only (never widened, never
 * read whole: a video may be a gigabyte). Over the ceiling, or a wrong
 * signature, removes the upload's objects (never while a record names one)
 * and, for a wrong signature, records one event. The same one deadline as
 * checkStoredUpload.
 */
export async function checkStoredUploadSignature(
  store: StoredUploadBucket,
  path: string,
  input: StoredUploadInput,
): Promise<StoredUploadResult> {
  return withStorageDeadline(UPLOAD_CHECK_BUDGET_MS, () => storedSignatureVerdict(store, path, input), notChecked);
}

/** checkStoredUploadSignature's steps, inside its one deadline. */
async function storedSignatureVerdict(
  store: StoredUploadBucket,
  path: string,
  input: StoredUploadInput,
): Promise<StoredUploadResult> {
  const head = await fetchObjectWindow(store, path, fetch, { maxTotalBytes: input.maxBytes });
  if (readTimedOut(head)) return notChecked();
  if (!head) return { ok: false, family: null, message: input.unreadableMessage, absent: true };
  if (head.overLimit) return refuseTooLarge(store, input);
  if (head.totalSize === 0) return refuseEmpty(store, input);
  const verdict = inspectUploadPrefix(head.prefix, input);
  if (!verdict.ok) {
    return refuseStored(store, input, verdict, {
      path,
      size: head.totalSize,
      bytes: head.prefix.byteLength === head.totalSize ? head.prefix : null,
    });
  }
  const clean = judged(verdict, input);
  return clean.ok ? { ...clean, bytes: head.prefix } : clean;
}

// ═══════════════════════ HELD, NOT DELETED (stage 6b) ═══════════════════════

/** A refused object's size, and its whole bytes when they are already in hand (else a hold reads them). */
export interface HeldBytesInHand {
  path: string;
  size: number;
  bytes: Uint8Array | null;
}

/**
 * The least time a hold must have left of the finalize's one deadline to
 * start (its record, the removal and the held write are each a step of their
 * own limit). With less, the objects are removed as before and nothing is held.
 */
export const HOLD_MIN_TIME_LEFT_MS = 15_000;

/** One held write or put-back: at most 25 MiB to a bucket of the same project. */
export const HELD_WRITE_LIMIT_MS = 20_000;

/** The sweep leaves an object younger than this alone (CONTRACT W1). */
export const HELD_SWEEP_MIN_AGE_MS = 15 * 60_000;

type AdminClient = ReturnType<typeof createAdminClient>;
type AdminBucket = ReturnType<AdminClient['storage']['from']>;

/** The service client for held files, or null when there is none: nothing is held then. */
function heldClient(): AdminClient | null {
  try {
    return createAdminClient() ?? null;
  } catch {
    return null;
  }
}

/** The held files' bucket, through the service client. */
function heldBucket(admin: AdminClient): AdminBucket {
  return admin.storage.from(HELD_UPLOADS_BUCKET);
}

/** How the database names an object: SHA-256 hex of "<bucket>/<key>" (CONTRACT section 3). */
export function heldObjectRef(bucket: string, key: string): string {
  return createHash('sha256').update(`${bucket}/${key}`, 'utf8').digest('hex');
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Whether a storage error is this one: its status code, or its own word (the
 * error's `code` or `error` field), never its message (which can name the
 * object). Only ever a yes or no.
 */
function storageErrorIs(error: unknown, statusCode: '404' | '409', words: RegExp): boolean {
  const e = (error ?? {}) as { statusCode?: unknown; status?: unknown; code?: unknown; error?: unknown };
  if (e.statusCode === statusCode || e.status === Number(statusCode)) return true;
  return (typeof e.code === 'string' && words.test(e.code)) || (typeof e.error === 'string' && words.test(e.error));
}

/** Storage's "already exists" for an upload with upsert false. */
function isAlreadyExists(error: unknown): boolean {
  return storageErrorIs(error, '409', /^(ResourceAlreadyExists|Duplicate|KeyAlreadyExists)$/);
}

/** Storage's "no such object". */
function isNotFound(error: unknown): boolean {
  return storageErrorIs(error, '404', /^(NoSuchKey|not_found|ObjectNotFound)$/);
}

/** A database error's own code, as a short token. */
function databaseCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(code) ? code : 'no_code';
}

/** At most one report a while per kind of trouble: a refusal flood must not become a report flood. */
const HOLD_REPORT_GAP_MS = 10 * 60_000;
const lastHoldReport = new Map<string, number>();
async function reportHoldTrouble(what: string, extra: Record<string, string>): Promise<void> {
  const now = Date.now();
  if (now - (lastHoldReport.get(what) ?? 0) < HOLD_REPORT_GAP_MS) return;
  lastHoldReport.set(what, now);
  await reportError(new Error(`held files: ${what}`), { tag: 'upload-checks.held', level: 'warning', extra });
}

/** For tests: forget when trouble was last reported. */
export function resetHeldReportsForTests(): void {
  lastHoldReport.clear();
}

/** One object of a refused upload, ready for its record: its bytes (null over the held limit) and its size. */
interface HeldCandidate {
  path: string;
  surface: HeldUploadSurface;
  size: number;
  bytes: Uint8Array | null;
}

/**
 * The whole of one refused object, read BEFORE anything is held (THE ORDER):
 * the bytes in hand when they are the whole object, else its size from
 * storage and one bounded whole read. Over the held limit: its size only (the
 * record answers too_large, which is counted; nothing is read). A read that
 * fails or is short: null, and this object is not held.
 */
async function heldCandidate(
  store: StoredUploadBucket,
  path: string,
  surface: HeldUploadSurface,
  inHand: HeldBytesInHand | null,
): Promise<HeldCandidate | null> {
  const objectSurface = heldSurfaceOfObject(surface, path);
  let size: number | null;
  if (inHand && inHand.path === path) {
    if (inHand.bytes && inHand.size > 0 && inHand.bytes.byteLength === inHand.size) {
      return { path, surface: objectSurface, size: inHand.size, bytes: inHand.bytes };
    }
    size = inHand.size;
  } else {
    const info = await settleInTime(STORAGE_STEP_LIMIT_MS, () => store.info(path));
    if (readTimedOut(info) || !info.answered) return null;
    const stated = info.value?.error ? null : info.value?.data?.size;
    size = typeof stated === 'number' && Number.isSafeInteger(stated) ? stated : null;
  }
  if (size === null || size < 1) return null;
  if (size > HELD_UPLOAD_LIMITS.maxObjectBytes) return { path, surface: objectSurface, size, bytes: null };
  const whole = await fetchObjectWhole(store, path, size);
  if (!(whole instanceof Uint8Array) || whole.byteLength !== size) return null;
  return { path, surface: objectSurface, size, bytes: whole };
}

type HoldAnswer = { held: true; heldKey: string; alreadyHeld: boolean } | { held: false };

/**
 * held_upload_record for one object (CONTRACT section 3). Held only when the
 * answer says held with a held key of the bucket's form; a refusal word, an
 * answer of another shape, an error or no answer in time is "not held".
 */
async function recordHold(
  admin: AdminClient,
  candidate: HeldCandidate,
  family: UploadRefusalFamily,
  by: UploadRemovedBy,
  pdfHeader: UploadInspectOptions['pdfHeader'],
): Promise<HoldAnswer> {
  const bucket = HELD_UPLOAD_BUCKET_OF[candidate.surface];
  const kind = candidate.bytes ? (sniffUploadKind(candidate.bytes, pdfHeader) ?? 'unknown') : 'unknown';
  const answer = await settleInTime(STORAGE_STEP_LIMIT_MS, (signal) =>
    admin
      .rpc('held_upload_record', {
        p_organization_id: by.organizationId,
        p_surface: candidate.surface,
        p_kind: kind,
        p_size_bytes: candidate.size,
        p_reason: HELD_UPLOAD_REASON_OF_FAMILY[family as keyof typeof HELD_UPLOAD_REASON_OF_FAMILY],
        p_uploaded_by: by.userId,
        p_object_ref: heldObjectRef(bucket, candidate.path),
        p_original_key: heldUploadKeptKey(candidate.surface, by.organizationId, candidate.path),
      })
      .abortSignal(signal),
  );
  if (readTimedOut(answer)) {
    await reportHoldTrouble('a hold was not recorded in time', { surface: candidate.surface });
    return { held: false };
  }
  if (!answer.answered || (answer.value as { error?: unknown } | null)?.error) {
    const error = answer.answered ? (answer.value as { error?: unknown }).error : answer.error;
    await reportHoldTrouble('a hold could not be recorded', { surface: candidate.surface, code: databaseCode(error) });
    return { held: false };
  }
  const data = (answer.value as { data?: unknown } | null)?.data as Record<string, unknown> | null | undefined;
  if (
    data?.held === true &&
    isLowerUuid(data.held_key) &&
    typeof data.already_held === 'boolean' &&
    data.held_bucket === HELD_UPLOADS_BUCKET
  ) {
    return { held: true, heldKey: data.held_key, alreadyHeld: data.already_held };
  }
  const refused = typeof data?.refused === 'string' && /^[a-z_]{1,32}$/.test(data.refused) ? data.refused : 'no_word';
  // A cap, too large or another file at a held path is counted by the
  // database and expected; any other answer is this code's mistake.
  if (!/^(uploader_cap|organization_cap|global_cap|too_large|held_other)$/.test(refused)) {
    await reportHoldTrouble('a hold was refused', { surface: candidate.surface, refused });
  }
  return { held: false };
}

/**
 * The held copy, written AFTER the original is gone: the bytes, declared
 * application/octet-stream, never overwriting (upsert false). "Already
 * exists" is done only for the same hold again (already_held); for a new
 * hold nothing can be there, so whatever is there is left and the write
 * counts as failed (the evidence is lost, as 6a lost it; the row stays for
 * the console and retention to close).
 */
async function writeHeldCopy(
  admin: AdminClient,
  heldKey: string,
  bytes: Uint8Array,
  alreadyHeld: boolean,
  surface: HeldUploadSurface,
): Promise<boolean> {
  const out = await settleInTime(HELD_WRITE_LIMIT_MS, () =>
    heldBucket(admin).upload(heldKey, bytes, { contentType: HELD_UPLOAD_CONTENT_TYPE, upsert: false }),
  );
  if (!readTimedOut(out) && out.answered) {
    const error = (out.value as { error?: unknown } | null)?.error;
    if (!error) return true;
    if (isAlreadyExists(error) && alreadyHeld) return true;
    await reportHoldTrouble('a held copy was not written', {
      surface,
      code: isAlreadyExists(error) ? 'already_exists' : storageErrorCode(error),
    });
    return false;
  }
  await reportHoldTrouble('a held copy was not written', { surface, code: readTimedOut(out) ? 'timed_out' : 'threw' });
  return false;
}

/**
 * What is done with a refused upload's objects once the look has cleared
 * them (no record names any): held where the contract holds them, else
 * removed exactly as 6a removes them (removeAndAudit). Used by the stored
 * finalize checks above and by the PO import's parse (its own look first).
 *
 * Held only for one of the four verdict families, on one of the twelve
 * stored surfaces, with the service client at hand and enough of the
 * deadline left. Then THE ORDER: every object read whole first; each
 * recorded; the originals removed in one call as before; the held copies
 * written; one audit line saying how many were held. Any object whose read
 * or record does not end in "held" is simply removed with the rest.
 */
export async function holdOrRemoveRefused(
  store: StoredUploadBucket,
  objects: readonly string[],
  surface: UploadSurface,
  why: UploadRemovalWhy,
  by: UploadRemovedBy,
  inHand: HeldBytesInHand | null = null,
  pdfHeader: UploadInspectOptions['pdfHeader'] = 'at_start',
): Promise<UploadRemovalOutcome> {
  const paths = [...new Set(objects)];
  const asBefore = () => removeAndAudit(store, paths, surface, why, by);
  if (paths.length === 0 || !isHeldUploadFamily(why) || !isHeldUploadSurface(surface)) return asBefore();
  if (stepTimeLimit(Number.POSITIVE_INFINITY) < HOLD_MIN_TIME_LEFT_MS) return asBefore();
  const admin = heldClient();
  if (!admin) return asBefore();

  // 1. The whole of each object, before anything is held.
  const candidates: HeldCandidate[] = [];
  for (const path of paths) {
    const candidate = await heldCandidate(store, path, surface, inHand);
    if (candidate) candidates.push(candidate);
  }
  // 2. One record each, while the deadline leaves room for the rest.
  const holds: Array<{ heldKey: string; alreadyHeld: boolean; bytes: Uint8Array; surface: HeldUploadSurface }> = [];
  for (const candidate of candidates) {
    if (stepTimeLimit(Number.POSITIVE_INFINITY) < HOLD_MIN_TIME_LEFT_MS) break;
    const answer = await recordHold(admin, candidate, why, by, pdfHeader);
    if (!answer.held) continue;
    if (candidate.bytes) holds.push({ ...answer, bytes: candidate.bytes, surface: candidate.surface });
    else await reportHoldTrouble('held without its bytes', { surface: candidate.surface });
  }
  // 3. The originals go first, as 6a removes them.
  const outcome = await removeObjects(store, paths);
  // 4. Then the held copies.
  let written = 0;
  for (const hold of holds) {
    if (await writeHeldCopy(admin, hold.heldKey, hold.bytes, hold.alreadyHeld, hold.surface)) written += 1;
  }
  await auditRemoval(surface, why, outcome, by, written);
  return outcome;
}

// ── Release's bytes (CONTRACT section 4), and the held bucket's own steps ──

export type HeldCopyRead =
  | { found: true; bytes: Uint8Array }
  | { found: false; why: 'object_missing' | 'storage_error' };

/**
 * Release step 2: the held copy, read back on the server (never a signed or
 * public link), bounded by the size its row recorded. A copy of another size
 * is not the one recorded: a storage error, nothing judged.
 */
export async function readHeldCopy(heldKey: string, sizeBytes: number): Promise<HeldCopyRead> {
  const admin = heldClient();
  if (
    !admin ||
    !isLowerUuid(heldKey) ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > HELD_UPLOAD_LIMITS.maxObjectBytes
  ) {
    return { found: false, why: 'storage_error' };
  }
  const got = await settleInTime(STORAGE_WHOLE_READ_LIMIT_MS, (signal) =>
    heldBucket(admin).download(heldKey, undefined, { signal }),
  );
  if (readTimedOut(got) || !got.answered) return { found: false, why: 'storage_error' };
  const { data, error } = (got.value ?? {}) as { data?: Blob | null; error?: unknown };
  if (error) return { found: false, why: isNotFound(error) ? 'object_missing' : 'storage_error' };
  if (!data || data.size !== sizeBytes) return { found: false, why: 'storage_error' };
  const body = await settleInTime(STORAGE_STEP_LIMIT_MS, () => data.arrayBuffer());
  if (readTimedOut(body) || !body.answered || body.value.byteLength !== sizeBytes) {
    return { found: false, why: 'storage_error' };
  }
  return { found: true, bytes: new Uint8Array(body.value) };
}

/**
 * Release step 3: the held bytes checked again with this module's own
 * verdict, recording nothing (this is not an upload; the refusal was
 * recorded when it came in). The re-check's kind is the authority from here.
 */
export function recheckHeldBytes(bytes: Uint8Array, options: UploadInspectOptions): UploadInspection {
  if (bytes.byteLength === 0) return { ok: false, family: 'wrong_type', code: 'not_accepted_kind' };
  return inspectUpload(bytes, options);
}

/**
 * Whether the object at a key is exactly these bytes: same size, then same
 * SHA-256 of a bounded whole read (W3, W4). Null when storage could not say.
 */
async function sameObjectAt(store: StoredUploadBucket, key: string, bytes: Uint8Array): Promise<boolean | null> {
  const info = await settleInTime(STORAGE_STEP_LIMIT_MS, () => store.info(key));
  if (readTimedOut(info) || !info.answered) return null;
  const stated = info.value?.error ? null : info.value?.data?.size;
  if (typeof stated !== 'number' || !Number.isSafeInteger(stated)) return null;
  if (stated !== bytes.byteLength) return false;
  const there = await fetchObjectWhole(store, key, stated);
  if (!(there instanceof Uint8Array)) return null;
  return there.byteLength === bytes.byteLength && sha256Hex(there) === sha256Hex(bytes);
}

/** The original bucket of a surface, through the service client, only at that surface's strict key in its organization. */
function originalPlace(
  surface: HeldUploadSurface,
  organizationId: string,
  key: string,
): { admin: AdminClient; store: AdminBucket } | null {
  if (heldUploadKeptKey(surface, organizationId, key) !== key) return null;
  const admin = heldClient();
  return admin ? { admin, store: admin.storage.from(HELD_UPLOAD_BUCKET_OF[surface]) } : null;
}

export type PutBackOutcome = 'put_back' | 'already_there' | 'place_taken' | 'storage_error';

/**
 * Release step 4: the re-checked bytes written back to their original key,
 * with the content type of the kind the re-check found, NEVER overwriting
 * (upsert false). "Already exists": the object there is compared with these
 * bytes (W3): the same size and SHA-256 is this file put back by an earlier
 * attempt (done); anything else is the place taken, and nothing is written.
 */
export async function putBackHeldUpload(
  surface: HeldUploadSurface,
  organizationId: string,
  key: string,
  bytes: Uint8Array,
  kind: UploadKind,
): Promise<PutBackOutcome> {
  const place = originalPlace(surface, organizationId, key);
  if (!place) return 'storage_error';
  const out = await settleInTime(HELD_WRITE_LIMIT_MS, () =>
    place.store.upload(key, bytes, { contentType: MIME_FOR_UPLOAD_KIND[kind], upsert: false }),
  );
  if (readTimedOut(out) || !out.answered) return 'storage_error';
  const error = (out.value as { error?: unknown } | null)?.error;
  if (!error) return 'put_back';
  if (!isAlreadyExists(error)) return 'storage_error';
  return (await sameObjectAt(place.store, key, bytes)) === true ? 'already_there' : 'place_taken';
}

export type TakeBackOutcome = 'taken_back' | 'left_alone' | 'storage_error';

/**
 * A release that lost its claim takes back what IT put back (CONTRACT
 * section 4, step 5), but only while the object at the key is still exactly
 * those bytes (W4): anything else there (a newer upload) is left alone, and
 * so is an object storage cannot compare. The held copy is never touched.
 */
export async function takeBackPutBack(
  surface: HeldUploadSurface,
  organizationId: string,
  key: string,
  bytes: Uint8Array,
): Promise<TakeBackOutcome> {
  const place = originalPlace(surface, organizationId, key);
  if (!place) return 'storage_error';
  if ((await sameObjectAt(place.store, key, bytes)) !== true) return 'left_alone';
  const removed = await removeObjects(place.store, [key]);
  return removed.done === 'removed' ? 'taken_back' : 'storage_error';
}

/** Whether a held copy is confirmed not there (a listing that names nothing by that key). */
async function heldCopyConfirmedAbsent(admin: AdminClient, key: string): Promise<boolean> {
  const listed = await settleInTime(STORAGE_STEP_LIMIT_MS, (signal) =>
    heldBucket(admin).list('', { limit: 100, search: key }, { signal }),
  );
  if (readTimedOut(listed) || !listed.answered) return false;
  const { data, error } = (listed.value ?? {}) as { data?: unknown; error?: unknown };
  if (error || !Array.isArray(data)) return false;
  return !data.some((o) => (o as { name?: unknown } | null)?.name === key);
}

export type HeldCopyDelete = 'deleted' | 'absent' | 'failed';

/**
 * Deletes one held copy (Remove, and Release step 6): "deleted" when storage
 * lists it as deleted, "absent" when storage deleted nothing and a listing
 * confirms nothing is there, else "failed".
 */
export async function deleteHeldCopy(heldKey: string): Promise<HeldCopyDelete> {
  const admin = heldClient();
  if (!admin || !isLowerUuid(heldKey)) return 'failed';
  const removed = await removeObjects(heldBucket(admin), [heldKey]);
  if (removed.done === 'removed') return 'deleted';
  if (removed.done === 'removal_failed' && removed.code === 'nothing_removed') {
    return (await heldCopyConfirmedAbsent(admin, heldKey)) ? 'absent' : 'failed';
  }
  return 'failed';
}

/**
 * The retention job's delete of held copies (at most 1000 keys a call): the
 * keys storage confirms gone, those it listed as deleted and, of the rest,
 * those a listing confirms not there. Null when storage did not answer the
 * delete: nothing is confirmed then (CONTRACT section 5: never confirm a
 * delete that errored or did not answer). A confirming listing starts only
 * while one more step still ends before `deadlineAt` (epoch ms), so the
 * job's own time limit bounds this call too.
 */
export async function deleteHeldCopies(keys: readonly string[], deadlineAt: number): Promise<string[] | null> {
  const admin = heldClient();
  // A row's key is a uuid, but the sweep also deletes whatever else sits at
  // the bucket's root (held_upload_unheld names any key no held row leads
  // to): any root name, never a path into a folder.
  const asked = [...new Set(keys)].filter(isHeldBucketRootKey);
  if (!admin || asked.length === 0 || asked.length > 1000) return asked.length === 0 ? [] : null;
  const removal = await settleInTime(STORAGE_STEP_LIMIT_MS, () => heldBucket(admin).remove(asked));
  if (readTimedOut(removal) || !removal.answered) return null;
  const { data, error } = (removal.value ?? {}) as { data?: unknown; error?: unknown };
  if (error || !Array.isArray(data)) return null;
  const listed = new Set(
    data.map((o) => (o as { name?: unknown } | null)?.name).filter((n): n is string => typeof n === 'string'),
  );
  const gone = asked.filter((k) => listed.has(k));
  // At most a few listings a call; a key not confirmed now is claimed again
  // by a later run once its claim lapses.
  for (const key of asked.filter((k) => !listed.has(k)).slice(0, HELD_ABSENCE_CHECKS_PER_CALL)) {
    if (Date.now() + STORAGE_STEP_LIMIT_MS > deadlineAt) break;
    if (await heldCopyConfirmedAbsent(admin, key)) gone.push(key);
  }
  return gone;
}

/** A name at the held bucket's root: not empty, no folder, no control character, at most 1024 characters. */
function isHeldBucketRootKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length < 1 || key.length > 1024 || key.includes('/')) return false;
  for (let i = 0; i < key.length; i += 1) if (key.charCodeAt(i) < 0x20) return false;
  return true;
}

/** How many keys one deleteHeldCopies call confirms absent by a listing, at most. */
export const HELD_ABSENCE_CHECKS_PER_CALL = 20;

/** One page of the held bucket for the sweep: the objects (key and when created) and the folder entries skipped. */
export interface HeldBucketPage {
  /** How many entries the page had (objects and folders). */
  listed: number;
  objects: Array<{ key: string; createdAt: number | null }>;
  /** Folder entries (no id): never an object of ours, skipped and counted (W2). */
  folders: number;
}

/**
 * One page of the held bucket's listing for the sweep, in a STABLE order (by
 * name) at the offset given (W2: the caller moves the offset on, and lists
 * every page before it deletes anything). Null when storage did not answer.
 */
export async function listHeldBucketPage(offset: number, limit: number): Promise<HeldBucketPage | null> {
  const admin = heldClient();
  if (!admin || !Number.isSafeInteger(offset) || offset < 0 || !(limit >= 1 && limit <= 1000)) return null;
  const got = await settleInTime(STORAGE_STEP_LIMIT_MS, (signal) =>
    heldBucket(admin).list('', { limit, offset, sortBy: { column: 'name', order: 'asc' } }, { signal }),
  );
  if (readTimedOut(got) || !got.answered) return null;
  const { data, error } = (got.value ?? {}) as { data?: unknown; error?: unknown };
  if (error || !Array.isArray(data)) return null;
  const page: HeldBucketPage = { listed: data.length, objects: [], folders: 0 };
  for (const entry of data) {
    const o = (entry ?? {}) as { id?: unknown; name?: unknown; created_at?: unknown };
    if (typeof o.name !== 'string') continue;
    if (o.id === null || o.id === undefined) {
      page.folders += 1;
      continue;
    }
    const created = typeof o.created_at === 'string' ? Date.parse(o.created_at) : Number.NaN;
    page.objects.push({ key: o.name, createdAt: Number.isFinite(created) ? created : null });
  }
  return page;
}
