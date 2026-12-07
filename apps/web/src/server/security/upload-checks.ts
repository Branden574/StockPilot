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
  inspectUploadWithNotes,
  MIME_FOR_UPLOAD_KIND,
  sniffUploadKind,
  type UploadInspection,
  type UploadInspectOptions,
  type UploadKind,
  type UploadNote,
  type UploadNoteWord,
  type UploadRefusalCode,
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
import { scanStoredUploadLater, UPLOAD_SCAN_COVERAGE } from './upload-scan';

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
 * nothing at all (but for a PDF accepted that the checks could not fully
 * read, recorded for the platform console as outcome allowed: see
 * recordNotFullyChecked): so a failed record can neither accept a refused
 * file nor refuse a clean one.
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
 * THE KNOWN-MALWARE SCAN (stage 6e-2, record only; upload-scan.ts). An
 * object a stored finalize below PASSED is sent to the scanner after the
 * response (scanPassedObject), once this module's answer is final: never
 * awaited, never able to change the answer, and skipped when the scanner is
 * not configured. Nothing is held or told on its account in this release.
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
 * for admins and the console. Two more say only that a file or a picture is
 * too large, with no number, because a smaller copy is what the person can do
 * about it (stage 6d). One for an empty file, which is not a refusal. Each
 * says what to do next.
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
 * A Word or Excel file that expands past what the check reads (stage 6d,
 * office_too_large). Refused as could not be checked, but trying again would
 * not help: the person is told to send a smaller file.
 */
export const UPLOAD_TOO_LARGE_TO_CHECK_MESSAGE =
  'This file is too large for us to check, so it was not added. Save a smaller copy of the file (or use Print to PDF) and upload that.';

/** A picture whose stated width and height are past the ceiling (stage 6d, image_too_many_pixels). */
export const UPLOAD_PICTURE_TOO_LARGE_MESSAGE =
  "This picture's dimensions are too large, so it was not added. Export a smaller copy of the picture and upload that.";

/**
 * An empty file, on every path: a stored object (lab walk 5, F1) and bytes in
 * hand (a multipart body, base64, a data URL: lab walk 6, W6-F1). Not a
 * refusal: no verdict, and nothing is recorded (an empty file carries nothing).
 */
export const UPLOAD_EMPTY_MESSAGE = 'This file is empty. Choose the file again and upload it.';

/** The sentence for a refusal, for this path: by its family, and for a size refusal by its code. */
function messageFor(
  refusal: { family: UploadRefusalFamily; code: UploadRefusalCode },
  input: UploadCheckInput,
): string {
  if (refusal.code === 'office_too_large') return UPLOAD_TOO_LARGE_TO_CHECK_MESSAGE;
  if (refusal.code === 'image_too_many_pixels') return UPLOAD_PICTURE_TOO_LARGE_MESSAGE;
  const family = refusal.family;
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
    message: messageFor(inspection, input),
  };
}

async function answer(
  inspection: UploadInspection,
  input: UploadCheckInput,
  notes: readonly UploadNote[] = [],
): Promise<UploadCheckResult> {
  const result = judged(inspection, input);
  if (!result.ok && input.notRecorded !== 'server_fetched_cover') {
    await recordRefusal(result.family, input.organizationId, input.headers);
  }
  if (result.ok) {
    noteAccepted(notes, result.kind, input);
    await recordNotFullyChecked(notes, result.kind, input);
  }
  return result;
}

/*
 * WHAT THE CHECKS NOTE AND DO NOT REFUSE (stage 6d, record only). A file that
 * passes may carry notes from lib/upload-inspect.ts: a fixed word and at most
 * a length, never a byte of the file, a name or a path (bytes after a
 * picture's own end that start no known file, a Word or Excel file that
 * expands unusually far for its size, a PDF form or remote action). Each
 * word is counted here, per kind of file, and reported at most once an hour
 * per instance (an info report, tag upload-checks.note: the word, the kind,
 * the path's surface, how many since the last report, the largest length),
 * so a rule is tightened only on evidence. Sent, never awaited: a note never changes an answer and
 * never delays one. A file no person sent records nothing, notes included.
 */
const NOTE_REPORT_GAP_MS = 60 * 60_000;

/**
 * ONE state per server instance for the upload checks' throttles and slots
 * (the note tally, the report clock, the remembered caps and the running hold
 * reads). A production build bundles this module into several route groups and
 * each copy evaluates it again; module variables would give each copy its own
 * tally and its own read slots. The state is kept on globalThis under a
 * registered symbol instead (upload-checks.one-state.test.ts).
 */
interface UploadChecksState {
  noteTally: Map<string, { count: number; largest: number; lastSent: number }>;
  lastHoldReport: Map<string, number>;
  /** Cap answers this instance remembers: key -> until when (ms since the epoch). */
  capsSeen: Map<string, number>;
  /** Whole reads for holds running now in this instance. */
  holdReadsRunning: number;
  /** The uploaders with a hold read running now: at most one read each (R2-2). */
  holdReadUploaders: Set<string>;
}
const UPLOAD_CHECKS_STATE = Symbol.for('stockpilot.upload-checks.state.v1');
const state: UploadChecksState = ((globalThis as { [UPLOAD_CHECKS_STATE]?: UploadChecksState })[
  UPLOAD_CHECKS_STATE
] ??= {
  noteTally: new Map(),
  lastHoldReport: new Map(),
  capsSeen: new Map(),
  holdReadsRunning: 0,
  holdReadUploaders: new Set(),
});

function noteAccepted(notes: readonly UploadNote[], kind: UploadKind, input: UploadCheckInput): void {
  if (notes.length === 0 || input.notRecorded === 'server_fetched_cover') return;
  try {
    // One count per word per file, with the largest length it carried.
    const words = new Map<UploadNoteWord, number>();
    for (const note of notes) words.set(note.word, Math.max(words.get(note.word) ?? 0, note.bytes ?? 0));
    const now = Date.now();
    for (const [word, bytes] of words) {
      const key = `${word}:${kind}`;
      const tally = state.noteTally.get(key) ?? { count: 0, largest: 0, lastSent: Number.NEGATIVE_INFINITY };
      tally.count += 1;
      tally.largest = Math.max(tally.largest, bytes);
      state.noteTally.set(key, tally);
      if (now - tally.lastSent < NOTE_REPORT_GAP_MS) continue;
      const extra = { note: word, kind, surface: input.surface, count: tally.count, largest_bytes: tally.largest };
      tally.count = 0;
      tally.largest = 0;
      tally.lastSent = now;
      void reportError(new Error(`upload note: ${word}`), { tag: 'upload-checks.note', level: 'info', extra }).catch(
        () => undefined,
      );
    }
  } catch {
    // A note that cannot be counted changes nothing.
  }
}

/** For tests: forget the note counts. */
export function resetUploadNotesForTests(): void {
  state.noteTally.clear();
}

/**
 * A PDF ACCEPTED THAT THE CHECKS COULD NOT FULLY READ (stage 6d). While the
 * PDF rule for a stream its own dictionary names and no reading decodes only
 * records (PDF_UNREADABLE_STREAM_MODE in lib/document-threat-scan.ts), each
 * such file is one event for the platform console as well as a note: malware,
 * outcome allowed (it was accepted), reason upload_not_fully_checked, with the
 * organization and where the request came from. Never the file, its name, a
 * path or a byte; the record has no column for the path's surface, which
 * stays in the note's report. An organization's own Blocked activity page
 * leaves the reason out (core SECURITY_EVENT_CONSOLE_ONLY_REASONS). A file no
 * person sent records nothing. Never throws.
 */
async function recordNotFullyChecked(
  notes: readonly UploadNote[],
  kind: UploadKind,
  input: UploadCheckInput,
): Promise<void> {
  if (kind !== 'pdf' || input.notRecorded === 'server_fetched_cover') return;
  if (!notes.some((note) => note.word === 'pdf_unreadable_stream')) return;
  try {
    const headers = input.headers ?? (await headersOfThisRequest());
    await recordSecurityEvent(
      {
        category: 'malware',
        outcome: 'allowed',
        reason: 'upload_not_fully_checked',
        source: sourceOf(headers),
        organizationId: input.organizationId,
      },
      headers,
    );
  } catch {
    // Never the caller's problem: the file was accepted whether or not it was counted.
  }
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
  const { inspection, notes } = inspectUploadWithNotes(bytes, input);
  return answer(inspection, input, notes);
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
export function storageErrorCode(error: unknown): string {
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
  return (await removeObjectsListed(store, paths)).outcome;
}

/**
 * The removal, and the keys storage listed as deleted (a hold needs to know
 * that the file it judged is gone, not only that something was).
 */
async function removeObjectsListed(
  store: { remove(paths: string[]): Promise<unknown> },
  paths: readonly string[],
): Promise<{ outcome: UploadRemovalOutcome; gone: ReadonlySet<string> }> {
  const none = new Set<string>();
  const removal = await settleInTime(STORAGE_STEP_LIMIT_MS, () => store.remove([...paths]));
  if (readTimedOut(removal)) {
    return { outcome: { done: 'removal_failed', objects: paths.length, code: 'timed_out' }, gone: none };
  }
  if (!removal.answered) {
    return {
      outcome: { done: 'removal_failed', objects: paths.length, code: storageErrorCode(removal.error) },
      gone: none,
    };
  }
  const answered = removal.value as { data?: unknown; error?: unknown } | null | undefined;
  if (answered?.error) {
    return {
      outcome: { done: 'removal_failed', objects: paths.length, code: storageErrorCode(answered.error) },
      gone: none,
    };
  }
  if (Array.isArray(answered?.data) && answered.data.length > 0) {
    const gone = new Set<string>();
    for (const entry of answered.data) {
      const name = (entry as { name?: unknown } | null)?.name;
      if (typeof name === 'string') gone.add(name);
    }
    return { outcome: { done: 'removed', objects: answered.data.length }, gone };
  }
  return { outcome: { done: 'removal_failed', objects: paths.length, code: 'nothing_removed' }, gone: none };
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
 * the storage error's code. Never a path or a name. A hold (stage 6b) adds
 * nothing to it: an organization sees a refused upload exactly as before.
 */
export async function auditRemoval(
  surface: UploadSurface,
  why: UploadRemovalWhy,
  outcome: UploadRemovalOutcome,
  by: UploadRemovedBy,
): Promise<void> {
  try {
    const ctx = { organizationId: by.organizationId, userId: by.userId } as ServiceContext;
    if (outcome.done === 'removed') {
      await audit(
        {
          event: 'security.upload_refused_removed',
          entityType: 'upload',
          entityId: null,
          extra: { surface, why, objects: outcome.objects },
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
          extra: { surface, why, objects: outcome.objects, code: outcome.code },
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
    message: messageFor(inspection, input),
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
  const passed: PassedObject = { size: null };
  const result = await withStorageDeadline(
    UPLOAD_CHECK_BUDGET_MS,
    () => storedUploadVerdict(store, path, input, passed),
    notChecked,
  );
  if (result.ok) scanPassedObject(store, path, input, passed);
  return result;
}

/**
 * The size of the object a stored finalize PASSED, set by the verdict's steps
 * on their passing answer only. A check whose deadline answered first is not
 * a pass (its answer is "could not be checked"), whatever its steps do later.
 */
interface PassedObject {
  size: number | null;
}

/**
 * THE KNOWN-MALWARE SCAN, RECORD ONLY (stage 6e-2; upload-scan.ts): an object
 * this check passed is sent to the scanner after the response, once the
 * answer above is final. Scheduled here, in the one shared place, for every
 * surface UPLOAD_SCAN_COVERAGE says is scanned at its finalize. Returns at
 * once and never throws; nothing it does reaches the answer.
 */
function scanPassedObject(
  store: StoredUploadBucket,
  path: string,
  input: StoredUploadInput,
  passed: PassedObject,
): void {
  try {
    if (passed.size === null || UPLOAD_SCAN_COVERAGE[input.surface]?.how !== 'at_finalize') return;
    scanStoredUploadLater({
      store,
      path,
      sizeBytes: passed.size,
      surface: input.surface,
      organizationId: input.organizationId,
      headers: input.headers ?? null,
    });
  } catch {
    // Never the upload's problem.
  }
}

/** checkStoredUpload's steps, inside its one deadline. */
async function storedUploadVerdict(
  store: StoredUploadBucket,
  path: string,
  input: StoredUploadInput,
  passed: PassedObject,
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
  const { inspection: verdict, notes } = inspectUploadWithNotes(whole, input);
  if (!verdict.ok) return refuseStored(store, input, verdict, { path, size: head.totalSize, bytes: whole });
  noteAccepted(notes, verdict.kind, input);
  await recordNotFullyChecked(notes, verdict.kind, input);
  const clean = judged(verdict, input);
  if (clean.ok) passed.size = head.totalSize;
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
  const passed: PassedObject = { size: null };
  const result = await withStorageDeadline(
    UPLOAD_CHECK_BUDGET_MS,
    () => storedSignatureVerdict(store, path, input, passed),
    notChecked,
  );
  if (result.ok) scanPassedObject(store, path, input, passed);
  return result;
}

/** checkStoredUploadSignature's steps, inside its one deadline. */
async function storedSignatureVerdict(
  store: StoredUploadBucket,
  path: string,
  input: StoredUploadInput,
  passed: PassedObject,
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
  if (clean.ok) passed.size = head.totalSize;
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
 * THE HOLD NEVER COSTS THE DELETE (review MF1). A hold runs inside the
 * finalize check's one deadline, after the check's own reads and its look,
 * and the refused objects are deleted whatever the hold does. So before
 * anything of its own the hold keeps back, of the time the check has left:
 *   - the delete, one step (STORAGE_STEP_LIMIT_MS),
 *   - the record, one step (STORAGE_STEP_LIMIT_MS),
 *   - the least time a held write is started with (HOLD_WRITE_MIN_MS),
 *   - what the check needs after the hold for the refusal's event and its
 *     answer (HOLD_ANSWER_MARGIN_MS, 6 s: longer than one try of the audit
 *     insert, 5 s, so a slow database cannot turn a finished refusal into
 *     "could not be checked").
 * That is HOLD_RESERVE_MS, 27 s. A hold starts only with at least that left
 * (else the objects are deleted as before and nothing is held), and the whole
 * read of a file not already in hand runs under its own shorter deadline:
 * what is left above the reserve, at most the signed link's and the whole
 * read's own limits (28 s). A read that has not finished by then is dropped:
 * no hold, the objects deleted as before. No report is awaited on the way.
 */
export const HOLD_ANSWER_MARGIN_MS = 6_000;
export const HOLD_WRITE_MIN_MS = 5_000;
export const HOLD_RESERVE_MS = 2 * STORAGE_STEP_LIMIT_MS + HOLD_WRITE_MIN_MS + HOLD_ANSWER_MARGIN_MS;
export const HOLD_MIN_TIME_LEFT_MS = HOLD_RESERVE_MS;
/** The signed link's step (8 s) and the whole read's own limit (STORAGE_WHOLE_READ_LIMIT_MS, 20 s); pinned by a test. */
export const HOLD_READ_LIMIT_MS = 28_000;

/** One held write or put-back: at most 25 MiB to a bucket of the same project. */
export const HELD_WRITE_LIMIT_MS = 20_000;

/** The sweep leaves an object younger than this alone (CONTRACT W1). */
export const HELD_SWEEP_MIN_AGE_MS = 15 * 60_000;

/**
 * THE INSTANCE'S OWN BRAKES (review S1). A refusal flood must not become a
 * flood of whole-file reads:
 *   - a cap answer (uploader_cap, organization_cap, global_cap) is remembered
 *     for HOLD_CAP_MEMO_MS for that uploader, that organization or everyone:
 *     while it stands, a refusal it covers is deleted as before with no read
 *     and no record (the database's refusal counts miss those; the cap itself
 *     is what they would have shown). Five minutes: a cap clears only when
 *     the console releases or removes held files or retention purges them, so
 *     a short wait costs nothing, and a capped uploader sending one refused
 *     file a second costs one read in three hundred instead of every one.
 *     At most HOLD_CAP_MEMO_MAX entries (the oldest goes first).
 *   - at most HOLD_READS_AT_ONCE whole reads for holds at once in one
 *     instance; a refusal past that is deleted as before. Four: each holds at
 *     most 25 MiB until its held write ends, so 100 MiB at worst on top of
 *     the checks' own reads, well inside a function's memory, while four
 *     refused files at the same moment in one instance is already far past
 *     anything an organization does by mistake. A file whose whole bytes the
 *     check already read takes no slot: nothing more is read.
 */
export const HOLD_CAP_MEMO_MS = 5 * 60_000;
export const HOLD_CAP_MEMO_MAX = 1_000;
export const HOLD_READS_AT_ONCE = 4;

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

/**
 * At most one report a while per kind of trouble: a refusal flood must not
 * become a report flood. Sent, never awaited: no report stands between a
 * refused file and its delete (MF1).
 */
const HOLD_REPORT_GAP_MS = 10 * 60_000;
function reportHoldTrouble(what: string, extra: Record<string, string>): void {
  const now = Date.now();
  if (now - (state.lastHoldReport.get(what) ?? 0) < HOLD_REPORT_GAP_MS) return;
  state.lastHoldReport.set(what, now);
  try {
    void reportError(new Error(`held files: ${what}`), { tag: 'upload-checks.held', level: 'warning', extra }).catch(
      () => undefined,
    );
  } catch {
    // A report that cannot be sent changes nothing here.
  }
}

const CAP_KEY_OF: Record<string, (by: UploadRemovedBy) => string> = {
  uploader_cap: (by) => `uploader:${by.userId}`,
  organization_cap: (by) => `organization:${by.organizationId}`,
  global_cap: () => 'global',
};

function rememberCap(word: string, by: UploadRemovedBy): void {
  const keyOf = CAP_KEY_OF[word];
  if (!keyOf) return;
  const key = keyOf(by);
  const now = Date.now();
  state.capsSeen.delete(key);
  if (state.capsSeen.size >= HOLD_CAP_MEMO_MAX) {
    for (const [k, until] of state.capsSeen) if (until <= now) state.capsSeen.delete(k);
    while (state.capsSeen.size >= HOLD_CAP_MEMO_MAX) {
      const oldest = state.capsSeen.keys().next().value;
      if (oldest === undefined) break;
      state.capsSeen.delete(oldest);
    }
  }
  state.capsSeen.set(key, now + HOLD_CAP_MEMO_MS);
}

/** True while a remembered cap covers this uploader, this organization or everyone. */
function capRemembered(by: UploadRemovedBy): boolean {
  const now = Date.now();
  for (const keyOf of Object.values(CAP_KEY_OF)) {
    const key = keyOf(by);
    const until = state.capsSeen.get(key);
    if (until === undefined) continue;
    if (until > now) return true;
    state.capsSeen.delete(key);
  }
  return false;
}

/** For tests: forget reports, remembered caps and running reads. */
export function resetHeldMemoryForTests(): void {
  state.lastHoldReport.clear();
  state.capsSeen.clear();
  state.holdReadsRunning = 0;
  state.holdReadUploaders.clear();
}

/** The judged object, ready for its record: its bytes (null over the held limit) and its size. */
interface HeldCandidate {
  path: string;
  surface: HeldUploadSurface;
  size: number;
  bytes: Uint8Array | null;
}

type HoldAnswer = { held: true; heldKey: string; alreadyHeld: boolean } | { held: false; refused?: string };

/**
 * held_upload_record for the judged object (CONTRACT section 3). Held only
 * when the answer says held with a held key of the bucket's form; a refusal
 * word, an answer of another shape, an error or no answer in time is "not
 * held". A cap is remembered (S1).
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
    reportHoldTrouble('a hold was not recorded in time', { surface: candidate.surface });
    return { held: false };
  }
  if (!answer.answered || (answer.value as { error?: unknown } | null)?.error) {
    const error = answer.answered ? (answer.value as { error?: unknown }).error : answer.error;
    reportHoldTrouble('a hold could not be recorded', { surface: candidate.surface, code: databaseCode(error) });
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
  rememberCap(refused, by);
  // A cap, too large or another file at a held path is counted by the
  // database and expected; any other answer is this code's mistake.
  if (!/^(uploader_cap|organization_cap|global_cap|too_large|held_other)$/.test(refused)) {
    reportHoldTrouble('a hold was refused', { surface: candidate.surface, refused });
  }
  return { held: false, refused };
}

/**
 * The held copy, written AFTER the original is gone and the hold recorded:
 * the bytes, declared application/octet-stream, never overwriting (upsert
 * false), in what the check has left above its answer margin. "Already
 * exists" is done only for the same hold again (already_held); for a new hold
 * nothing can be there, so whatever is there is left and the write counts as
 * failed (the evidence is lost, as 6a lost it; the row stays for the console
 * and retention to close).
 */
async function writeHeldCopy(
  admin: AdminClient,
  heldKey: string,
  bytes: Uint8Array,
  alreadyHeld: boolean,
  surface: HeldUploadSurface,
  limitMs: number,
): Promise<boolean> {
  const out =
    limitMs > 0
      ? await settleInTime(limitMs, () =>
          heldBucket(admin).upload(heldKey, bytes, { contentType: HELD_UPLOAD_CONTENT_TYPE, upsert: false }),
        )
      : null;
  if (out && !readTimedOut(out) && out.answered) {
    const error = (out.value as { error?: unknown } | null)?.error;
    if (!error) return true;
    if (isAlreadyExists(error) && alreadyHeld) return true;
    reportHoldTrouble('a held copy was not written', {
      surface,
      code: isAlreadyExists(error) ? 'already_exists' : storageErrorCode(error),
    });
    return false;
  }
  reportHoldTrouble('a held copy was not written', { surface, code: out && !readTimedOut(out) ? 'threw' : 'timed_out' });
  return false;
}

/**
 * The whole of the judged object, under the read's own deadline (MF1), in
 * one of HOLD_READS_AT_ONCE slots, at most one per uploader (S1, R2-2). Null when there is no slot, the read
 * fails or is short, or it has not finished by its deadline: nothing is held,
 * and the slot is free again at once. With bytes, the slot stays taken
 * (`slotTaken`) until the caller's held write is done: the slots bound the
 * bytes held in memory, not only the reads.
 */
async function readJudgedWhole(
  store: StoredUploadBucket,
  path: string,
  size: number,
  budgetMs: number,
  surface: HeldUploadSurface,
  uploaderId: string,
): Promise<{ bytes: Uint8Array | null; slotTaken: boolean }> {
  if (!(budgetMs > 0)) return { bytes: null, slotTaken: false };
  // One read slot per uploader: one member cannot take the instance's slots from everyone else (R2-2).
  if (state.holdReadUploaders.has(uploaderId)) return { bytes: null, slotTaken: false };
  if (state.holdReadsRunning >= HOLD_READS_AT_ONCE) {
    reportHoldTrouble('too many held reads at once', { surface });
    return { bytes: null, slotTaken: false };
  }
  state.holdReadsRunning += 1;
  state.holdReadUploaders.add(uploaderId);
  let whole: Uint8Array | null | StorageReadTimedOut = null;
  try {
    whole = await withStorageDeadline<Uint8Array | null | StorageReadTimedOut>(
      Math.min(budgetMs, HOLD_READ_LIMIT_MS),
      () => fetchObjectWhole(store, path, size),
      () => ({ timedOut: true }),
    );
  } catch {
    whole = null;
  }
  if (whole instanceof Uint8Array && whole.byteLength === size) return { bytes: whole, slotTaken: true };
  state.holdReadsRunning -= 1;
  state.holdReadUploaders.delete(uploaderId);
  // Not finished by its deadline, failed or short: not held, deleted as before.
  if (readTimedOut(whole)) reportHoldTrouble('a held read did not finish in time', { surface });
  return { bytes: null, slotTaken: false };
}

/**
 * What is done with a refused upload's objects once the look has cleared
 * them (no record names any): the file the check JUDGED is held where the
 * contract holds it, and every object (the judged file and any companion: a
 * thumbnail, a poster) is deleted exactly as 6a deletes it. Used by the stored
 * finalize checks above and by the PO import's parse (its own look first).
 *
 * Held only for one of the four verdict families, on one of the twelve
 * stored surfaces, with the judged file named (`judged`), the service client
 * at hand, no remembered cap covering it (S1) and the reserve left of the
 * deadline (MF1). Then, in this order:
 *   1. the judged file's whole bytes: those the check already has, else one
 *      read under its own shorter deadline in one of the instance's slots;
 *   2. every object deleted, in one call, as before; when the judged file is
 *      not among those storage lists as deleted, ONE more try (S4), and when
 *      it is still not, nothing is recorded or written: the line says what the
 *      removal came to, as 6a's does;
 *   3. the hold recorded: never while the original is live, so the console
 *      never lists as held a file that is still where it was uploaded;
 *   4. the held copy written.
 * A companion is never held: it was never judged (Q4). Anything short of
 * "held" on the way leaves the objects deleted exactly as before. The one
 * audit line is 6a's, with nothing about the hold in it (MF2).
 */
export async function holdOrRemoveRefused(
  store: StoredUploadBucket,
  objects: readonly string[],
  surface: UploadSurface,
  why: UploadRemovalWhy,
  by: UploadRemovedBy,
  judged: HeldBytesInHand | null = null,
  pdfHeader: UploadInspectOptions['pdfHeader'] = 'at_start',
): Promise<UploadRemovalOutcome> {
  const paths = [...new Set(objects)];
  const asBefore = () => removeAndAudit(store, paths, surface, why, by);
  if (paths.length === 0 || !isHeldUploadFamily(why) || !isHeldUploadSurface(surface)) return asBefore();
  if (!judged || !paths.includes(judged.path) || !(judged.size > 0)) return asBefore();
  // Never an Infinity budget: outside a check, the hold has one check's worth.
  const left = Math.min(stepTimeLimit(Number.POSITIVE_INFINITY), UPLOAD_CHECK_BUDGET_MS);
  if (!(left >= HOLD_MIN_TIME_LEFT_MS)) return asBefore();
  if (capRemembered(by)) return asBefore();
  const admin = heldClient();
  if (!admin) return asBefore();

  const deadlineAt = Date.now() + left;
  const timeLeft = () => deadlineAt - Date.now();
  const heldSurface = heldSurfaceOfObject(surface, judged.path);

  // 1. The judged file's whole bytes, before anything is deleted.
  let candidate: HeldCandidate | null = null;
  let slotTaken = false;
  if (judged.bytes && judged.bytes.byteLength === judged.size) {
    candidate = { path: judged.path, surface: heldSurface, size: judged.size, bytes: judged.bytes };
  } else if (judged.size > HELD_UPLOAD_LIMITS.maxObjectBytes) {
    // Too large to hold: recorded by its size alone (the database counts it).
    candidate = { path: judged.path, surface: heldSurface, size: judged.size, bytes: null };
  } else {
    const read = await readJudgedWhole(store, judged.path, judged.size, timeLeft() - HOLD_RESERVE_MS, heldSurface, by.userId);
    slotTaken = read.slotTaken;
    if (read.bytes) candidate = { path: judged.path, surface: heldSurface, size: judged.size, bytes: read.bytes };
  }
  try {
    // 2. Every object deleted, as before; one more try when the judged file is not listed gone.
    const first = await removeObjectsListed(store, paths);
    let outcome = first.outcome;
    let judgedGone = first.gone.has(judged.path);
    if (candidate && !judgedGone && timeLeft() >= HOLD_RESERVE_MS) {
      const again = await removeObjectsListed(store, paths);
      judgedGone = again.gone.has(judged.path);
      // Storage said it removed something yet never named the judged file, twice: its answer may have changed shape (R2-1).
      if (!judgedGone && (outcome.done === 'removed' || again.outcome.done === 'removed')) {
        reportHoldTrouble('deleted, but storage did not name the judged file', {
          surface: heldSurface,
          removed: String(again.outcome.done === 'removed' ? again.outcome.objects : outcome.done === 'removed' ? outcome.objects : 0),
        });
      }
      if (again.outcome.done === 'removed') {
        outcome =
          outcome.done === 'removed'
            ? { done: 'removed', objects: outcome.objects + again.outcome.objects }
            : { done: 'removed', objects: again.outcome.objects };
      }
    }
    // 3 and 4. Recorded, then written, only once the original is gone.
    if (candidate && judgedGone && timeLeft() >= STORAGE_STEP_LIMIT_MS + HOLD_WRITE_MIN_MS + HOLD_ANSWER_MARGIN_MS) {
      const answer = await recordHold(admin, candidate, why, by, pdfHeader);
      if (answer.held && candidate.bytes) {
        await writeHeldCopy(
          admin,
          answer.heldKey,
          candidate.bytes,
          answer.alreadyHeld,
          candidate.surface,
          Math.min(HELD_WRITE_LIMIT_MS, timeLeft() - HOLD_ANSWER_MARGIN_MS),
        );
      } else if (answer.held) {
        reportHoldTrouble('held without its bytes', { surface: candidate.surface });
      }
    }
    await auditRemoval(surface, why, outcome, by);
    return outcome;
  } finally {
    if (slotTaken) {
      state.holdReadsRunning -= 1;
      state.holdReadUploaders.delete(by.userId);
    }
  }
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
 * those bytes (W4): anything else there (a newer upload) is left alone. An
 * object storage cannot compare is left where it is too, but answered as
 * storage_error: what was put back may still be there (review S5). The held
 * copy is never touched.
 */
export async function takeBackPutBack(
  surface: HeldUploadSurface,
  organizationId: string,
  key: string,
  bytes: Uint8Array,
): Promise<TakeBackOutcome> {
  const place = originalPlace(surface, organizationId, key);
  if (!place) return 'storage_error';
  const same = await sameObjectAt(place.store, key, bytes);
  if (same === null) return 'storage_error';
  if (!same) return 'left_alone';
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
 * job's own time limit bounds this call too (no other bound). `unconfirmed`
 * says why a key is not in `gone`: "storage" when a listing failed or still
 * names it, "time" when the deadline came first, else null.
 */
export async function deleteHeldCopies(
  keys: readonly string[],
  deadlineAt: number,
): Promise<{ gone: string[]; unconfirmed: 'storage' | 'time' | null } | null> {
  const admin = heldClient();
  // A row's key is a uuid, but the sweep also deletes whatever else sits at
  // the bucket's root (held_upload_unheld names any key no held row leads
  // to): any root name, never a path into a folder.
  const asked = [...new Set(keys)].filter(isHeldBucketRootKey);
  if (!admin || asked.length === 0 || asked.length > 1000)
    return asked.length === 0 ? { gone: [], unconfirmed: null } : null;
  const removal = await settleInTime(STORAGE_STEP_LIMIT_MS, () => heldBucket(admin).remove(asked));
  if (readTimedOut(removal) || !removal.answered) return null;
  const { data, error } = (removal.value ?? {}) as { data?: unknown; error?: unknown };
  if (error || !Array.isArray(data)) return null;
  const listed = new Set(
    data.map((o) => (o as { name?: unknown } | null)?.name).filter((n): n is string => typeof n === 'string'),
  );
  const gone = asked.filter((k) => listed.has(k));
  // A key storage did not list as deleted is confirmed by a listing, within
  // the time left; one not confirmed now is claimed again by a later run once
  // its claim lapses.
  let unconfirmed: 'storage' | 'time' | null = null;
  for (const key of asked.filter((k) => !listed.has(k))) {
    if (Date.now() + STORAGE_STEP_LIMIT_MS > deadlineAt) {
      unconfirmed ??= 'time';
      break;
    }
    if (await heldCopyConfirmedAbsent(admin, key)) gone.push(key);
    else unconfirmed = 'storage';
  }
  return { gone, unconfirmed };
}

/** A name at the held bucket's root: not empty, no folder, no control character, at most 1024 characters. */
function isHeldBucketRootKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length < 1 || key.length > 1024 || key.includes('/')) return false;
  for (let i = 0; i < key.length; i += 1) if (key.charCodeAt(i) < 0x20) return false;
  return true;
}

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
