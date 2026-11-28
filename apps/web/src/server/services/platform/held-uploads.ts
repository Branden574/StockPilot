import 'server-only';

import { reportError } from '@/lib/error-reporter';
import { poImportFileCheck } from '@/lib/po-imports/file-check';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  deleteHeldCopies,
  deleteHeldCopy,
  HELD_SWEEP_MIN_AGE_MS,
  listHeldBucketPage,
  putBackHeldUpload,
  readHeldCopy,
  recheckHeldBytes,
  takeBackPutBack,
} from '@/server/security/upload-checks';
import { fetchAllRowsByIds, rawErrorText } from '@/server/services/lib/fetch-by-ids';

import {
  HELD_UPLOAD_BUCKET_OF,
  heldUploadReleaseOffered,
  isHeldUploadSurface,
  isLowerUuid,
  readHeldUploadCounts,
  readHeldUploadHistory,
  readHeldUploadList,
  type HeldReleaseOutcome,
  type HeldRemoveOutcome,
  type HeldUploadCounts,
  type HeldUploadHistory,
  type HeldUploadListPage,
  type HeldUploadListState,
  type HeldUploadSurface,
} from '@stockpilot/core';

/**
 * HELD FILES in the platform console (part 6, stage 6b; migration 0483;
 * CONTRACT sections 4 and 5): the reads of the console's section, the two
 * presses (Release, Remove), and the retention job's step.
 *
 * This module and server/security/upload-checks.ts are the only callers of
 * the held_upload_* functions (held-uploads.guard.test.ts): the upload check
 * records a hold, and everything else is here. Every call is the service
 * client's (the functions are granted to service_role only) and carries a
 * time limit. The storage steps on held bytes and on the held bucket are the
 * upload check's own (readHeldCopy, putBackHeldUpload, takeBackPutBack,
 * deleteHeldCopy, deleteHeldCopies, listHeldBucketPage): nothing here
 * downloads, signs or links a held file, and nothing here could.
 *
 * No gate of its own: the files that import it are the doors. The section's
 * reads are rendered only under requirePlatformAdmin() or asked through the
 * console read gate (checkPlatformConsoleRead); the presses only after
 * checkPlatformAdmin({ requireStepUp: true }) and the typed word
 * (server/actions/platform/held-uploads.ts); the retention step only from the
 * cron route behind CRON_SECRET.
 *
 * THE RECORD OF A PRESS. The platform audit (platform_admin_audit) takes a
 * fixed list of action words, held by a CHECK in the database, and none of
 * them is a held file's release or removal; no word is invented here and no
 * migration added (part-6b-web/QUESTIONS.md Q1). Each press is recorded by
 * the database itself, in the held file's own history (held_upload_events:
 * released, removed or abandoned, with the acting admin's id), in the same
 * transaction as the close. Nothing is written to the organization's audit
 * log (review MF2): an organization sees a refused upload exactly as before,
 * and nothing of the console's presses.
 */

/** How long one console read may take. */
export const HELD_UPLOADS_READ_BUDGET_MS = 6_000;
/** How long the names of uploaders and closers may take before they are left out. */
export const HELD_UPLOADS_NAMES_BUDGET_MS = 3_000;
/** One claim, close or give-up: each function's lock wait is 2 s. */
const ACTION_CALL_LIMIT_MS = 8_000;

const TAG = 'platform.held-uploads';

/** A function the database does not have yet (Postgres, then PostgREST's schema cache). */
const MISSING_FUNCTION_CODES = new Set(['42883', 'PGRST202']);

type AdminClient = ReturnType<typeof createAdminClient>;
type Answer = { data: unknown; error: { code?: string; message?: string } | null };

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(code) ? code : 'no_code';
}

function timedOut(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

const asObject = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

// ───────────────────────── the console's reads ─────────────────────────

export interface HeldUploadsView {
  /** Null when the summary was not asked for (a next page) or could not be read. */
  counts: HeldUploadCounts | null;
  page: HeldUploadListPage;
  /** Each uploader's and closer's name (or email), by user id, read now. */
  names: Record<string, string>;
}

export type HeldUploadsRead = { ok: true; view: HeldUploadsView } | { ok: false };

/** The names (else the sign-in emails) of these accounts, now. A failure leaves them out, reported once. */
async function namesOf(
  admin: AdminClient,
  ids: readonly string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const wanted = [...new Set(ids.filter(isLowerUuid))];
  if (wanted.length === 0) return out;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = fetchAllRowsByIds<{ id?: unknown; full_name?: unknown; email?: unknown }>(
      wanted,
      (batch) => (from, to) =>
        admin
          .from('user_profiles')
          .select('id, full_name, email')
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
    work.catch(() => undefined);
    const rows = await Promise.race([
      work,
      new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), HELD_UPLOADS_NAMES_BUDGET_MS);
      }),
    ]);
    if (rows === 'late') throw new Error('the names took too long');
    for (const row of rows) {
      if (typeof row.id !== 'string') continue;
      const name =
        typeof row.full_name === 'string' && row.full_name.trim() ? row.full_name.trim() : null;
      const email = typeof row.email === 'string' ? row.email : null;
      const shown = (name ?? email)?.slice(0, 200);
      if (shown) out[row.id] = shown;
    }
  } catch (err) {
    await reportError(new Error(rawErrorText(err)), {
      tag: `${TAG}.names`,
      level: 'warning',
      extra: { count: wanted.length },
    });
  } finally {
    clearTimeout(timer);
  }
  return out;
}

/**
 * The section's read: one page of the list (newest first; a next page by
 * the cursor the last one gave) and, when asked, the summary; then the
 * names of the people on the page. Never throws: a failed read is
 * { ok: false }, reported once with its code (never a value from a row).
 */
export async function readHeldUploads(opts: {
  state: HeldUploadListState;
  cursor: string | null;
  withCounts: boolean;
  limit?: number;
}): Promise<HeldUploadsRead> {
  try {
    const admin = createAdminClient();
    const signal = () => AbortSignal.timeout(HELD_UPLOADS_READ_BUDGET_MS);
    const [list, summary] = await Promise.all([
      admin
        .rpc('held_upload_list', {
          p_state: opts.state,
          p_limit: opts.limit ?? 50,
          p_cursor: opts.cursor,
        })
        .abortSignal(signal()) as unknown as Promise<Answer>,
      opts.withCounts
        ? (admin.rpc('held_upload_counts').abortSignal(signal()) as unknown as Promise<Answer>)
        : Promise.resolve(null),
    ]);
    if (list.error) {
      await reportError(new Error(`held_upload_list could not be read (${codeOf(list.error)})`), {
        tag: `${TAG}.list`,
        level: 'warning',
        extra: { code: codeOf(list.error) },
      });
      return { ok: false };
    }
    const page = readHeldUploadList(list.data);
    if (!page.ok || page.refused !== null) {
      await reportError(
        new Error('held_upload_list answered a shape or a refusal this build does not take'),
        {
          tag: `${TAG}.list`,
          level: 'warning',
          extra: page.ok ? { refused: page.refused } : { where: page.where.slice(0, 80) },
        },
      );
      return { ok: false };
    }
    let counts: HeldUploadCounts | null = null;
    if (summary) {
      const read = summary.error ? null : readHeldUploadCounts(summary.data);
      if (read?.ok) counts = read.value;
      else {
        await reportError(new Error('held_upload_counts could not be read'), {
          tag: `${TAG}.counts`,
          level: 'warning',
          extra: summary.error
            ? { code: codeOf(summary.error) }
            : { where: read && !read.ok ? read.where.slice(0, 80) : '' },
        });
      }
    }
    const ids = page.value.items
      .flatMap((it) => [it.uploadedBy, it.closedBy])
      .filter((x): x is string => x !== null);
    return { ok: true, view: { counts, page: page.value, names: await namesOf(admin, ids) } };
  } catch (err) {
    await reportError(
      new Error(
        timedOut(err) ? 'held files took too long to read' : 'held files could not be read',
      ),
      {
        tag: `${TAG}.read`,
        level: 'warning',
        extra: { code: timedOut(err) ? 'timeout' : codeOf(err) },
      },
    );
    return { ok: false };
  }
}

export type HeldUploadHistoryRead =
  | { ok: true; history: HeldUploadHistory; names: Record<string, string> }
  | { ok: false; notFound: boolean };

/** One held file's history, newest first, with the actors' names now. Never throws. */
export async function readHeldUploadHistoryView(id: string): Promise<HeldUploadHistoryRead> {
  try {
    const admin = createAdminClient();
    const { data, error } = (await admin
      .rpc('held_upload_history', { p_id: id })
      .abortSignal(AbortSignal.timeout(HELD_UPLOADS_READ_BUDGET_MS))) as unknown as Answer;
    if (error)
      throw Object.assign(new Error('held_upload_history failed'), { code: codeOf(error) });
    const read = readHeldUploadHistory(data);
    if (!read.ok) throw new Error('held_upload_history answered a shape this build does not know');
    if (read.refused === 'not_found') return { ok: false, notFound: true };
    if (read.refused !== null) throw new Error('held_upload_history was refused');
    const ids = read.value.events.map((e) => e.actorUserId).filter((x): x is string => x !== null);
    return { ok: true, history: read.value, names: await namesOf(admin, ids) };
  } catch (err) {
    await reportError(
      new Error(timedOut(err) ? 'a held file history took too long' : rawErrorText(err)),
      {
        tag: `${TAG}.history`,
        level: 'warning',
        extra: { code: timedOut(err) ? 'timeout' : codeOf(err) },
      },
    );
    return { ok: false, notFound: false };
  }
}

// ───────────────────────── the presses ─────────────────────────

/** Who pressed: the account id and the email Auth verified for this request. */
export interface HeldUploadActor {
  userId: string;
  email: string;
}

/** A claim the database gave this press (CONTRACT section 4). */
interface Claim {
  claimId: string;
  heldKey: string;
  surface: HeldUploadSurface;
  kind: string;
  sizeBytes: number;
  organizationId: string | null;
  reason: string | null;
  originalBucket: string | null;
  originalKey: string | null;
}

type ClaimRefused = 'not_held' | 'busy' | 'not_releasable' | 'not_found' | 'failed';

/** One call with a time limit; its answer, or null when it raised, failed or did not answer in time. */
async function call(
  admin: AdminClient,
  fn:
    | 'held_upload_claim'
    | 'held_upload_mark_released'
    | 'held_upload_mark_removed'
    | 'held_upload_abandon',
  args: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  try {
    let answer: Answer;
    if (fn === 'held_upload_claim') {
      answer = (await admin
        .rpc('held_upload_claim', args)
        .abortSignal(AbortSignal.timeout(ACTION_CALL_LIMIT_MS))) as unknown as Answer;
    } else if (fn === 'held_upload_mark_released') {
      answer = (await admin
        .rpc('held_upload_mark_released', args)
        .abortSignal(AbortSignal.timeout(ACTION_CALL_LIMIT_MS))) as unknown as Answer;
    } else if (fn === 'held_upload_mark_removed') {
      answer = (await admin
        .rpc('held_upload_mark_removed', args)
        .abortSignal(AbortSignal.timeout(ACTION_CALL_LIMIT_MS))) as unknown as Answer;
    } else {
      answer = (await admin
        .rpc('held_upload_abandon', args)
        .abortSignal(AbortSignal.timeout(ACTION_CALL_LIMIT_MS))) as unknown as Answer;
    }
    if (answer.error) {
      await reportError(new Error(`${fn} failed (${codeOf(answer.error)})`), {
        tag: `${TAG}.${fn}`,
        level: 'warning',
        extra: { code: codeOf(answer.error) },
      });
      return null;
    }
    return asObject(answer.data);
  } catch (err) {
    await reportError(
      new Error(`${fn} ${timedOut(err) ? 'took too long' : 'could not be called'}`),
      {
        tag: `${TAG}.${fn}`,
        level: 'warning',
        extra: { code: timedOut(err) ? 'timeout' : codeOf(err) },
      },
    );
    return null;
  }
}

/** held_upload_claim, read: the claim, or why not. */
async function claim(
  admin: AdminClient,
  id: string,
  action: 'release' | 'remove',
  actor: HeldUploadActor,
): Promise<{ claim: Claim } | { refused: ClaimRefused }> {
  const a = await call(admin, 'held_upload_claim', {
    p_id: id,
    p_action: action,
    p_actor_user_id: actor.userId,
  });
  if (!a) return { refused: 'failed' };
  if (a.claimed !== true) {
    const word = a.refused;
    if (word === 'not_held' || word === 'busy' || word === 'not_releasable' || word === 'not_found')
      return { refused: word };
    return { refused: 'failed' };
  }
  const size = a.size_bytes;
  if (
    !isLowerUuid(a.claim_id) ||
    !isLowerUuid(a.held_key) ||
    a.held_key !== id ||
    !isHeldUploadSurface(a.surface) ||
    typeof a.kind !== 'string' ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    !(a.organization_id === null || isLowerUuid(a.organization_id))
  ) {
    // A claim this build cannot read: give it up at once rather than hold the row for 15 minutes.
    if (isLowerUuid(a.claim_id)) {
      await call(admin, 'held_upload_abandon', {
        p_id: id,
        p_claim_id: a.claim_id,
        p_actor_user_id: actor.userId,
        p_why: 'cancelled',
      });
    }
    return { refused: 'failed' };
  }
  return {
    claim: {
      claimId: a.claim_id,
      heldKey: a.held_key,
      surface: a.surface,
      kind: a.kind,
      sizeBytes: size,
      organizationId: a.organization_id as string | null,
      reason: typeof a.reason === 'string' ? a.reason : null,
      originalBucket: typeof a.original_bucket === 'string' ? a.original_bucket : null,
      originalKey: typeof a.original_key === 'string' ? a.original_key : null,
    },
  };
}

type AbandonWhy = 'check_refused' | 'object_missing' | 'storage_error' | 'cancelled';

/** Gives a claim up (the file stays held; its history names who and why). Best effort: a lost claim lapses in 15 minutes. */
async function giveUp(
  admin: AdminClient,
  id: string,
  c: Claim,
  actor: HeldUploadActor,
  why: AbandonWhy,
): Promise<void> {
  await call(admin, 'held_upload_abandon', {
    p_id: id,
    p_claim_id: c.claimId,
    p_actor_user_id: actor.userId,
    p_why: why,
  });
}

/**
 * The import that names a PO import file's key, if one still does and can
 * still be parsed again. When more than one does (a key is unique to its
 * upload, so only by a mistake), the newest decides (review S10).
 */
async function importNaming(
  admin: AdminClient,
  organizationId: string,
  key: string,
): Promise<{ sourceType: string } | null | 'failed'> {
  try {
    const { data, error } = (await admin
      .from('po_imports')
      .select('id, source_type, status')
      .eq('organization_id', organizationId)
      .eq('storage_path', key)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1)
      .abortSignal(AbortSignal.timeout(ACTION_CALL_LIMIT_MS))) as unknown as Answer;
    if (error || !Array.isArray(data)) return 'failed';
    const row = asObject(data[0]);
    if (!row || typeof row.source_type !== 'string') return null;
    // An approved or cancelled import is never parsed again: nothing would read the file.
    if (row.status === 'approved' || row.status === 'canceled') return null;
    return { sourceType: row.source_type };
  } catch {
    return 'failed';
  }
}

/**
 * RELEASE (CONTRACT section 4, W3, W4; the first release: a PO import file
 * only). Claim; the import that names the key must still be there; read the
 * held copy; check it again with the check the parse runs (recording
 * nothing); put it back with upsert false (W3: already there and the same
 * bytes is done; anything else is the place taken); close; only then delete
 * the held copy (once more on a failure; then it is the sweep's). A close
 * that answers claim_lost or not_releasable takes back what THIS attempt put
 * back, only while the object there is still those bytes (W4), and never
 * touches the held copy. Every other stop gives the claim up with its why.
 * Once the file was put back, an end that cannot say where it is (a close
 * with no answer, a take-back storage did not finish) is 'unconfirmed', never
 * "nothing was changed" (review S5).
 */
export async function releaseHeldUpload(
  actor: HeldUploadActor,
  id: string,
): Promise<HeldReleaseOutcome> {
  if (!isLowerUuid(id)) return 'not_found';
  let admin: AdminClient;
  try {
    admin = createAdminClient();
  } catch {
    return 'failed';
  }
  const got = await claim(admin, id, 'release', actor);
  if ('refused' in got) return got.refused;
  const c = got.claim;
  const stop = async (
    why: AbandonWhy,
    outcome: HeldReleaseOutcome,
  ): Promise<HeldReleaseOutcome> => {
    await giveUp(admin, id, c, actor, why);
    return outcome;
  };

  if (!heldUploadReleaseOffered(c.surface)) return stop('cancelled', 'not_offered');
  if (
    c.organizationId === null ||
    c.originalKey === null ||
    c.originalBucket !== HELD_UPLOAD_BUCKET_OF[c.surface]
  ) {
    return stop('cancelled', 'not_releasable');
  }
  // A PO import file is put back only where an import still names it, and
  // checked as that import's parse would check it.
  const naming = await importNaming(admin, c.organizationId, c.originalKey);
  if (naming === 'failed') return stop('cancelled', 'failed');
  if (naming === null) return stop('cancelled', 'nothing_names_it');

  const copy = await readHeldCopy(c.heldKey, c.sizeBytes);
  if (!copy.found) return stop(copy.why, copy.why);
  const verdict = recheckHeldBytes(copy.bytes, poImportFileCheck(naming.sourceType));
  if (!verdict.ok) return stop('check_refused', 'still_fails');

  const put = await putBackHeldUpload(
    c.surface,
    c.organizationId,
    c.originalKey,
    copy.bytes,
    verdict.kind,
  );
  if (put === 'place_taken') return stop('storage_error', 'place_taken');
  if (put === 'storage_error') return stop('storage_error', 'storage_error');

  const closed = await call(admin, 'held_upload_mark_released', {
    p_id: id,
    p_claim_id: c.claimId,
    p_actor_user_id: actor.userId,
  });
  if (closed === null) {
    // No answer: the close may have landed, and the file is back at its key
    // either way. Nothing is taken back (that could remove a released file);
    // the claim is given up (refused if it did land), the person is told the
    // file may already be back, and a retry finds it there and closes (W3).
    return stop('cancelled', 'unconfirmed');
  }
  if (closed.closed === true) {
    // Only now the held copy goes: once more on a failure, then the sweep's.
    if ((await deleteHeldCopy(c.heldKey)) === 'failed') await deleteHeldCopy(c.heldKey);
    return 'released';
  }
  // An earlier attempt closed it; this one found the file already there.
  if (closed.refused === 'not_held') return 'not_held';
  // Refused: take back what THIS attempt put back, while it is still those
  // bytes (W4); never the held copy, and never what an earlier attempt put
  // there (W3's "already there").
  const takenBack =
    put === 'put_back'
      ? await takeBackPutBack(c.surface, c.organizationId, c.originalKey, copy.bytes)
      : 'left_alone';
  // A take-back storage did not finish: the file may still be at its key.
  const unsure = takenBack === 'storage_error';
  // Someone else holds the row now: their claim, not this one, decides.
  if (closed.refused === 'claim_lost') {
    if (unsure) return 'unconfirmed';
    return takenBack === 'taken_back' ? 'claim_lost' : 'claim_lost_nothing_taken';
  }
  if (unsure) return stop('cancelled', 'unconfirmed');
  // Otherwise the claim is given up, so the purge (an organization deleted
  // since the claim) or a retry need not wait for it to lapse.
  return stop('cancelled', closed.refused === 'not_releasable' ? 'not_releasable' : 'failed');
}

/**
 * REMOVE (CONTRACT section 4): claim; delete the held copy (deleted, or
 * confirmed not there); close as removed. A storage error gives the claim
 * up (storage_error) and the file stays held.
 */
export async function removeHeldUpload(
  actor: HeldUploadActor,
  id: string,
): Promise<HeldRemoveOutcome> {
  if (!isLowerUuid(id)) return 'not_found';
  let admin: AdminClient;
  try {
    admin = createAdminClient();
  } catch {
    return 'failed';
  }
  const got = await claim(admin, id, 'remove', actor);
  if ('refused' in got) return got.refused === 'not_releasable' ? 'failed' : got.refused;
  const c = got.claim;
  if ((await deleteHeldCopy(c.heldKey)) === 'failed') {
    await giveUp(admin, id, c, actor, 'storage_error');
    return 'storage_error';
  }
  const closed = await call(admin, 'held_upload_mark_removed', {
    p_id: id,
    p_claim_id: c.claimId,
    p_actor_user_id: actor.userId,
  });
  if (closed?.closed === true) return 'removed';
  if (closed?.refused === 'claim_lost') return 'claim_lost';
  if (closed?.refused === 'not_held') return 'not_held';
  await giveUp(admin, id, c, actor, 'cancelled');
  return 'failed';
}

// ───────────────────────── the retention job's step ─────────────────────────

/** No new call of the held files' step starts after this long into it (it runs beside the other purges). */
export const HELD_RETENTION_BUDGET_MS = 40_000;
/** Purge rounds a run, at most (CONTRACT section 5 suggests 10). */
export const HELD_RETENTION_ROUNDS = 10;
/** Rows one purge claim takes, at most. */
export const HELD_RETENTION_BATCH = 100;
/** Pages of the bucket one sweep lists, at most, and how many keys a page. */
export const HELD_SWEEP_PAGES = 5;
export const HELD_SWEEP_PAGE_SIZE = 1000;
const RETENTION_CALL_LIMIT_MS = 8_000;
/**
 * Past the budget, how long a step already started may still confirm deletes
 * by a listing: the held step then ends within about 72 s of its start (the
 * budget, a claim, a delete, a listing and a confirm in flight), well inside
 * the job's 120 s, and it runs beside the other purges, not after them.
 */
const RETENTION_LISTING_GRACE_MS = 25_000;
const BUSY_RETRY_MS = 500;

export type HeldRetentionStop =
  'time_limit' | 'round_limit' | 'busy' | 'page_limit' | 'storage' | 'missing';

/** What one run did, in counts only (the job's JSON answer). */
export interface HeldUploadsRetention {
  /** False when the functions are not in the database (reported once). */
  ok: boolean;
  missing: boolean;
  rounds: number;
  claimed: number;
  /** Held copies storage confirmed gone. */
  deleted: number;
  expired: number;
  notExpired: number;
  refusalRowsDeleted: number;
  sweep: {
    pages: number;
    listed: number;
    /** Folder entries: skipped and counted (W2). */
    folders: number;
    /** Objects younger than 15 minutes, or with no time: skipped (W1). */
    young: number;
    checked: number;
    unheld: number;
    deleted: number;
  };
  /** True when the run stopped with work possibly left (the next run takes it). */
  partial: boolean;
  stop: HeldRetentionStop | null;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One retention call with its own time limit (the default POST rpc, so it reads the primary: W1). */
async function retentionCall(
  admin: AdminClient,
  fn: 'held_upload_purge_claim' | 'held_upload_purge_confirm' | 'held_upload_unheld',
  args: Record<string, unknown>,
): Promise<Answer> {
  const signal = AbortSignal.timeout(RETENTION_CALL_LIMIT_MS);
  if (fn === 'held_upload_purge_claim') {
    return (await admin
      .rpc('held_upload_purge_claim', args)
      .abortSignal(signal)) as unknown as Answer;
  }
  if (fn === 'held_upload_purge_confirm') {
    return (await admin
      .rpc('held_upload_purge_confirm', args)
      .abortSignal(signal)) as unknown as Answer;
  }
  return (await admin.rpc('held_upload_unheld', args).abortSignal(signal)) as unknown as Answer;
}

class MissingFunction extends Error {
  constructor(readonly code: string) {
    super('a held files function is missing');
  }
}

function failure(fn: string, error: { code?: string } | null): Error {
  const code = codeOf(error);
  return MISSING_FUNCTION_CODES.has(code)
    ? new MissingFunction(code)
    : new Error(`${fn} failed (${code})`);
}

const countOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;

/**
 * THE HELD FILES' RETENTION (CONTRACT section 5), one run, in its own time
 * budget, beside the job's other purges:
 *   1. rounds (at most HELD_RETENTION_ROUNDS): held_upload_purge_claim(100);
 *      busy once is tried again after BUSY_RETRY_MS, twice stops the run;
 *      the claimed copies deleted from the held bucket in one call; then
 *      held_upload_purge_confirm with ONLY the ids storage confirmed gone (a
 *      delete that errored or did not answer confirms nothing); another
 *      round only while the batch was full;
 *   2. the sweep: the bucket listed in name order, a moving offset, at most
 *      HELD_SWEEP_PAGES pages, every page before anything is deleted (W2);
 *      folder entries skipped and counted; objects younger than 15 minutes
 *      (or with no time) skipped (W1); the rest asked of held_upload_unheld,
 *      a page at a time, through the default POST rpc on the primary (W1);
 *      what it names deleted.
 * Counts only in the answer; `partial` when it stopped with work possibly
 * left. Null when a call failed (reported, counts only); the functions
 * missing is { ok: false, missing: true }, reported once as a warning.
 * Never throws.
 */
export async function runHeldUploadsRetention(): Promise<HeldUploadsRetention | null> {
  const started = Date.now();
  const timeLeft = () => HELD_RETENTION_BUDGET_MS - (Date.now() - started);
  const listingsUntil = started + HELD_RETENTION_BUDGET_MS + RETENTION_LISTING_GRACE_MS;
  const out: HeldUploadsRetention = {
    ok: true,
    missing: false,
    rounds: 0,
    claimed: 0,
    deleted: 0,
    expired: 0,
    notExpired: 0,
    refusalRowsDeleted: 0,
    sweep: { pages: 0, listed: 0, folders: 0, young: 0, checked: 0, unheld: 0, deleted: 0 },
    partial: false,
    stop: null,
  };
  const stopWith = (why: HeldRetentionStop) => {
    out.partial = true;
    out.stop ??= why;
  };
  try {
    const admin = createAdminClient();

    // 1. The purge rounds.
    let busyTries = 0;
    for (;;) {
      if (out.rounds >= HELD_RETENTION_ROUNDS) {
        stopWith('round_limit');
        break;
      }
      if (timeLeft() <= 0) {
        stopWith('time_limit');
        break;
      }
      const claimed = await retentionCall(admin, 'held_upload_purge_claim', {
        p_limit: HELD_RETENTION_BATCH,
      });
      if (claimed.error) throw failure('held_upload_purge_claim', claimed.error);
      const a = asObject(claimed.data);
      if (
        !a ||
        typeof a.busy !== 'boolean' ||
        !Array.isArray(a.claimed) ||
        typeof a.more !== 'boolean'
      ) {
        throw new Error('held_upload_purge_claim answered a shape this build does not know');
      }
      if (a.busy) {
        busyTries += 1;
        if (busyTries >= 2) {
          stopWith('busy');
          break;
        }
        await pause(BUSY_RETRY_MS);
        continue;
      }
      busyTries = 0;
      out.rounds += 1;
      out.refusalRowsDeleted += countOf(a.refusal_rows_deleted) ?? 0;
      // A held copy's key is its row's id; anything else is not taken.
      const ids = a.claimed
        .map(asObject)
        .filter(
          (r): r is Record<string, unknown> =>
            r !== null && isLowerUuid(r.id) && r.held_key === r.id,
        )
        .map((r) => r.id as string);
      out.claimed += ids.length;
      if (ids.length > 0) {
        if (!isLowerUuid(a.claim_id))
          throw new Error('held_upload_purge_claim answered rows without a claim');
        const deletion = await deleteHeldCopies(ids, listingsUntil);
        if (deletion === null) {
          // Storage did not answer: confirm nothing; the claims lapse and a later run takes them again.
          stopWith('storage');
          break;
        }
        const gone = deletion.gone;
        out.deleted += gone.length;
        if (gone.length > 0) {
          const confirmed = await retentionCall(admin, 'held_upload_purge_confirm', {
            p_claim_id: a.claim_id,
            p_ids: gone,
          });
          if (confirmed.error) throw failure('held_upload_purge_confirm', confirmed.error);
          const c = asObject(confirmed.data);
          const expired = countOf(c?.expired);
          if (!c || expired === null || (c.refused !== null && c.refused !== undefined)) {
            throw new Error(
              'held_upload_purge_confirm answered a refusal or a shape this build does not take',
            );
          }
          out.expired += expired;
          out.notExpired += countOf(c.not_expired) ?? 0;
        }
        if (gone.length < ids.length) stopWith(deletion.unconfirmed === 'time' ? 'time_limit' : 'storage');
      }
      if (!a.more) break;
    }

    // 2. The sweep: every page listed first (W2), then asked and deleted.
    const now = Date.now();
    const candidates: string[] = [];
    let offset = 0;
    for (;;) {
      if (out.sweep.pages >= HELD_SWEEP_PAGES) {
        stopWith('page_limit');
        break;
      }
      if (timeLeft() <= 0) {
        stopWith('time_limit');
        break;
      }
      const page = await listHeldBucketPage(offset, HELD_SWEEP_PAGE_SIZE);
      if (page === null) {
        stopWith('storage');
        break;
      }
      out.sweep.pages += 1;
      out.sweep.listed += page.listed;
      out.sweep.folders += page.folders;
      for (const o of page.objects) {
        if (o.createdAt === null || now - o.createdAt < HELD_SWEEP_MIN_AGE_MS) out.sweep.young += 1;
        else candidates.push(o.key);
      }
      if (page.listed < HELD_SWEEP_PAGE_SIZE) break;
      // Never the same offset twice in one run.
      offset += page.listed;
    }
    for (let at = 0; at < candidates.length; at += HELD_SWEEP_PAGE_SIZE) {
      if (timeLeft() <= 0) {
        stopWith('time_limit');
        break;
      }
      const keys = candidates.slice(at, at + HELD_SWEEP_PAGE_SIZE);
      const asked = await retentionCall(admin, 'held_upload_unheld', { p_keys: keys });
      if (asked.error) throw failure('held_upload_unheld', asked.error);
      const u = asObject(asked.data);
      if (!u || !Array.isArray(u.unheld) || (u.refused !== null && u.refused !== undefined)) {
        throw new Error(
          'held_upload_unheld answered a refusal or a shape this build does not take',
        );
      }
      out.sweep.checked += countOf(u.checked) ?? 0;
      // Only keys this page asked about are ever deleted.
      const askedSet = new Set(keys);
      const orphans = u.unheld.filter((k): k is string => typeof k === 'string' && askedSet.has(k));
      out.sweep.unheld += orphans.length;
      if (orphans.length > 0) {
        const deletion = await deleteHeldCopies(orphans, listingsUntil);
        if (deletion === null) {
          stopWith('storage');
          break;
        }
        out.sweep.deleted += deletion.gone.length;
        if (deletion.unconfirmed === 'time') stopWith('time_limit');
      }
    }
    // W2: a folder entry is skipped, and reported (review S7): only the
    // service role writes this bucket, so one should never exist, and objects
    // under it would block 0483's rollback. A count only, never a name.
    if (out.sweep.folders > 0) {
      await reportError(new Error('Held files retention: folder entries in the held bucket'), {
        tag: 'cron.security-events-retention',
        level: 'warning',
        extra: { table: 'held_uploads', folders: out.sweep.folders },
      });
    }
  } catch (err) {
    if (err instanceof MissingFunction) {
      await reportError(new Error('Held files retention: a held files function is missing'), {
        tag: 'cron.security-events-retention',
        level: 'warning',
        extra: { table: 'held_uploads', code: err.code },
      });
      return { ...out, ok: false, missing: true, partial: true, stop: 'missing' };
    }
    await reportError(err, {
      tag: 'cron.security-events-retention',
      extra: {
        table: 'held_uploads',
        rounds: out.rounds,
        claimed: out.claimed,
        deleted: out.deleted,
      },
    });
    return null;
  }
  if (out.partial) {
    await reportError(new Error(`Held files retention stopped early (${out.stop})`), {
      tag: 'cron.security-events-retention',
      level: 'warning',
      extra: { table: 'held_uploads', stop: out.stop, rounds: out.rounds, claimed: out.claimed },
    });
  }
  return out;
}
