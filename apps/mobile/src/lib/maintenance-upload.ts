/**
 * Multi-photo upload for a maintenance request (Task 19). Mirrors the WEB
 * upload sequence step-for-step (maintenance-photos-panel.tsx's `uploadOne`):
 * resize/transcode -> mint -> PUT master -> finalize (the server makes the
 * thumbnail; B29 dropped the client's own).
 *
 * THE STEPS LIVE IN signed-photo-upload.ts (F1-4). `uploadSignedPhoto` there
 * is the one orchestration (and it documents the native-PUT and
 * `expo-file-system/legacy` landmines); this module supplies the maintenance
 * endpoints and their error mapping, so `uploadMaintenancePhoto` is a thin
 * wrapper with the behaviour it always had. `UploadError` and
 * `createPhotoAttemptGuard` moved with it, and `checkPhotoCap` moved to
 * photo-cap.ts (no native imports, so pure modules can use it); all three are
 * re-exported here, so every existing import keeps working.
 *
 * A Retry of a photo whose finalize got NO answer (the bytes are on the
 * server and the row may be recorded) finalizes the SAME upload again instead
 * of minting a new one: the server answers 409 already_recorded for an upload
 * it already recorded (read here as success), so a lost answer never becomes a
 * second attachment row. The upload to resume is remembered in this module,
 * per request + kind + picked file, only until it is recorded or refused.
 * Every other failure leaves nothing behind: a Retry is a fresh attempt.
 *
 * Only these errors are thrown: UploadError (the app's own sentences) and
 * ApiError (the server's answer, already worded for display). The network
 * layer's own text is never thrown on (connection-copy.ts).
 */
import { type MaintenanceAttachmentKind } from '@stockpilot/core';

import { ApiError } from './api';
import { CONNECTION_FAILURE_COPY, describeNoAnswer } from './connection-copy';
import { finalizePhoto, mintPhotoUpload, type MintPayload } from './maintenance-api';
import { UploadError, uploadSignedPhoto } from './signed-photo-upload';

export { checkPhotoCap } from './photo-cap';
export { UploadError, createPhotoAttemptGuard, type PhotoAttemptGuard } from './signed-photo-upload';

/** The sentence for any finalize refusal (the server's reason is not shown
 *  here; the maintenance screens have always said this). */
const MAINTENANCE_FINALIZE_REFUSED_COPY = 'That photo was refused by the server.';

/** The sentence when the phone could not make the picked photo ready. */
export const MAINTENANCE_PHOTO_PREPARE_FAILED_COPY =
  'This photo could not be prepared for upload. Try again or choose another photo.';

/** An upload whose bytes are on the server and whose finalize may be recorded. */
interface ResumableUpload {
  path: string;
  thumbPath: string;
  originalFilename: string;
  declaredMime: string;
}

const resumable = new Map<string, ResumableUpload>();

/** Forget every remembered upload (tests). */
export function clearMaintenanceUploadResumes(): void {
  resumable.clear();
}

function detailsOf(e: unknown): { reason?: unknown; attachmentId?: unknown } {
  const d = e instanceof ApiError ? e.details : undefined;
  return typeof d === 'object' && d !== null ? (d as { reason?: unknown; attachmentId?: unknown }) : {};
}

/**
 * What a failed finalize means. 'recorded': the server already has this
 * upload (a repeated finalize). 'unconfirmed': no answer, a 5xx, "being
 * saved" or the per-person limit: the upload stays recorded-or-not, so the
 * retry finalizes it again. 'refused': the server answered and said no.
 */
function classifyFinalizeFailure(e: unknown):
  | { kind: 'recorded'; id: string }
  | { kind: 'unconfirmed'; message: string }
  | { kind: 'refused' } {
  if (!(e instanceof ApiError)) return { kind: 'unconfirmed', message: describeNoAnswer(e) };
  const { reason, attachmentId } = detailsOf(e);
  if (e.status === 409 && reason === 'already_recorded') {
    return { kind: 'recorded', id: typeof attachmentId === 'string' ? attachmentId : '' };
  }
  if (e.status === 409 && reason === 'being_saved') return { kind: 'unconfirmed', message: e.message };
  if (e.status === 429 || e.status >= 500) return { kind: 'unconfirmed', message: e.message || CONNECTION_FAILURE_COPY };
  return { kind: 'refused' };
}

export async function uploadMaintenancePhoto(
  requestId: string,
  asset: { uri: string; fileName?: string },
  onProgress: (fraction: number) => void,
  options?: { kind?: MaintenanceAttachmentKind },
): Promise<{ id: string }> {
  // Task 10 (migration 0317/spec §2.2): defaults to 'requester', matching
  // web's `MaintenancePhotosPanel` (kind prop default 'requester') — and,
  // like that panel, ALWAYS sent explicitly on both calls below rather than
  // omitted for the default case. `optional` on this options bag (not a
  // required 4th positional arg) keeps every existing 3-arg call site
  // (app/maintenance/new.tsx's requester-photo flow) compiling unchanged.
  const kind: MaintenanceAttachmentKind = options?.kind ?? 'requester';
  const resumeKey = `${requestId}|${kind}|${asset.uri}`;

  // One finalize call, with the answer read: the row's id, or the UploadError
  // the screen shows. The upload stays remembered unless the server answered.
  const finalizeUpload = async (upload: ResumableUpload): Promise<{ id: string }> => {
    try {
      const res = await finalizePhoto(requestId, { ...upload, kind });
      resumable.delete(resumeKey);
      return res;
    } catch (e) {
      const outcome = classifyFinalizeFailure(e);
      if (outcome.kind === 'recorded') {
        resumable.delete(resumeKey);
        return { id: outcome.id };
      }
      if (outcome.kind === 'unconfirmed') {
        throw new UploadError('unconfirmed', outcome.message);
      }
      resumable.delete(resumeKey);
      throw new UploadError('rejected', MAINTENANCE_FINALIZE_REFUSED_COPY);
    }
  };

  // A Retry after a finalize with no answer: record the SAME upload again.
  const earlier = resumable.get(resumeKey);
  if (earlier) return finalizeUpload(earlier);

  let stage: 'prepare' | 'mint' | 'put' | 'record' = 'prepare';
  try {
    return await uploadSignedPhoto<MintPayload, { id: string }>(
      {
        // Server mint (rate-limited, entity-checked). `kind` threaded through
        // explicitly (Task 10): createUploadUrl scopes its per-kind rate-limit
        // count and manage-gate on this, not just the finalize step.
        mint: async (photo) => {
          stage = 'mint';
          const ticket = await mintPhotoUpload(requestId, {
            fileExt: photo.ext,
            originalFilename: photo.originalFilename,
            kind,
          });
          stage = 'put';
          return ticket;
        },
        // Route contract (maintenance-attachments.ts `createUploadUrl`): 409,
        // NEVER 429, on rate-limit. The server's own message is already the
        // right copy ("Too many uploads in the last hour...") and is forwarded
        // verbatim. Anything else passes through untouched.
        mapMintError: (err) =>
          err instanceof ApiError && err.status === 409
            ? new UploadError('rate_limited', err.message)
            : err,
        // The bytes are on the server: from here a failed finalize is resumed
        // with this same upload, never a new one.
        onUploaded: (ticket, photo) => {
          stage = 'record';
          resumable.set(resumeKey, {
            path: ticket.path,
            thumbPath: ticket.thumbPath,
            originalFilename: photo.originalFilename,
            declaredMime: photo.declaredMime,
          });
        },
        // No thumbUploadUrl (B29): finalize makes the thumbnail from the
        // cleaned photo and writes it over anything sent to that name
        // (2026-09-27), as exception evidence's does, so the phone no longer
        // makes or sends one. The mint still answers a thumbSignedUrl: phones
        // on older updates PUT to it, and finalize replaces what they sent.
        // `kind` threaded through explicitly (Task 10): this IS the step that
        // records the kind on the row; a mint-only threading would record
        // every proof photo as 'requester'.
        finalize: (ticket, photo) =>
          finalizeUpload({
            path: ticket.path,
            thumbPath: ticket.thumbPath,
            originalFilename: photo.originalFilename,
            declaredMime: photo.declaredMime,
          }),
      },
      asset,
      onProgress,
    );
  } catch (e) {
    // Only the app's own sentences and the server's answers leave this
    // function; whatever the network layer or a native module said does not.
    if (e instanceof UploadError || e instanceof ApiError) throw e;
    if (stage === 'prepare') throw new UploadError('upload_failed', MAINTENANCE_PHOTO_PREPARE_FAILED_COPY);
    if (stage === 'put') throw new UploadError('upload_failed', CONNECTION_FAILURE_COPY);
    throw new UploadError('upload_failed', describeNoAnswer(e));
  }
}
