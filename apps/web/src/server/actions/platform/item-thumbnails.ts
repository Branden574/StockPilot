'use server';

import { z } from 'zod';

import { checkPlatformAdmin, checkPlatformConsoleRead } from '@/lib/auth/platform-admin';
import { reportError } from '@/lib/error-reporter';
import { unexpectedActionError } from '@/server/lib/action-error-result';
import {
  readMissingThumbnailCounts,
  runPlatformThumbnailBatch,
  THUMBNAIL_BATCH_MAX,
  type ThumbnailOutcomeCounts,
} from '@/server/services/platform/item-thumbnails-backfill';

import { err, ok, type ActionResult } from '@stockpilot/core';

/**
 * THE CONSOLE'S "MAKE MISSING THUMBNAILS" (docket B31), as Server Actions:
 * the press on /platform/maintenance (components/platform/
 * item-thumbnails-panel.tsx) and the count it shows.
 *
 * The press asks checkPlatformAdmin({ requireStepUp: true }) FIRST: the
 * verified allowlisted email and a FRESH second factor. A stale code answers
 * details.reason 'aal2_required', so useStepUp() asks for the code in place
 * and presses once more. Then the verified pair must be the session's, then
 * the input is read (strict). One press is one batch
 * (server/services/platform/item-thumbnails-backfill.ts), recorded in the
 * platform audit trail before it reads a photo; a record that cannot be
 * written stops it with nothing done. The secret-holder route
 * (app/api/admin/backfill-item-thumbs) is the same engine behind another door.
 *
 * The count is a read for a page that is already open: the console read gate
 * (checkPlatformConsoleRead) first, the console's own rule, one refusal.
 */

const NOT_AUTHORIZED = 'Not authorized.';
const STEP_UP = 'Enter your authenticator code to continue.';
const INVALID = 'That request was not valid. Reload this page and try again.';
const NOTHING_DONE_READ = 'The photos could not be read just now, so nothing was done. Try again.';
const NOTHING_DONE_RECORD_REFUSED =
  'The platform audit trail refused the record of this run, so nothing was done. Try again.';
const NOTHING_DONE_NO_ANSWER =
  'No answer came back from the platform audit trail, so nothing was done. A record of the attempt may exist. Try again.';
const UNEXPECTED =
  'Something went wrong, so the run may have stopped part way. Reload this page to see the count, then press again.';
const COUNT_UNREADABLE = 'The count could not be read just now. Try again.';

const uuid = z.string().uuid();

const runInput = z
  .object({
    organizationId: uuid.nullable().optional(),
    dryRun: z.boolean(),
    limit: z.number().int().min(1).max(THUMBNAIL_BATCH_MAX),
    afterId: uuid.nullable().optional(),
  })
  .strict();

const countInput = z.object({ organizationId: uuid.nullable() }).strict();

export interface MissingThumbnailsRun {
  dryRun: boolean;
  organizationId: string | null;
  processed: number;
  counts: ThumbnailOutcomeCounts;
  /** Photos still without a thumbnail in the scope asked for (null: unreadable). */
  remaining: number | null;
  /** The same, in every organization. */
  remainingAll: number | null;
  /** The last row of this batch: the next press continues after it. */
  lastId: string | null;
}

/** Run ONE batch: an organization or every organization, a dry run or not, 1 to 60 photos. */
export async function makeMissingThumbnailsAction(
  input: z.input<typeof runInput>,
): Promise<ActionResult<MissingThumbnailsRun>> {
  const gate = await checkPlatformAdmin({ requireStepUp: true });
  if (!gate.ok) {
    return gate.reason === 'aal2_required'
      ? err('forbidden', STEP_UP, { reason: 'aal2_required' })
      : err('forbidden', NOT_AUTHORIZED);
  }
  if (!gate.verifiedUserId || gate.verifiedUserId !== gate.session.userId) {
    await reportError(
      new Error('a thumbnail run was refused: the verified id is not the session id'),
      { tag: 'actions.platform.item-thumbnails.actor_mismatch' },
    );
    return err('forbidden', NOT_AUTHORIZED);
  }
  const parsed = runInput.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);

  try {
    const run = await runPlatformThumbnailBatch({
      actorUserId: gate.verifiedUserId,
      actorEmail: gate.verifiedEmail,
      organizationId: parsed.data.organizationId ?? null,
      dryRun: parsed.data.dryRun,
      limit: parsed.data.limit,
      afterId: parsed.data.afterId ?? null,
    });
    if (!run.ok) {
      if (run.code === 'read_failed') return err('internal_error', NOTHING_DONE_READ);
      return err(
        'internal_error',
        run.code === 'record_refused' ? NOTHING_DONE_RECORD_REFUSED : NOTHING_DONE_NO_ANSWER,
      );
    }
    return ok({
      dryRun: run.dryRun,
      organizationId: run.organizationId,
      processed: run.processed,
      counts: run.counts,
      remaining: run.remaining,
      remainingAll: run.remainingAll,
      lastId: run.lastId,
    });
  } catch (e) {
    return unexpectedActionError(e, 'actions.platform.item-thumbnails.run', {
      message: UNEXPECTED,
    });
  }
}

/** Photos without a thumbnail: every organization, and the one chosen (else null). */
export async function readMissingThumbnailsAction(
  input: z.input<typeof countInput>,
): Promise<ActionResult<{ all: number | null; organization: number | null }>> {
  const gate = await checkPlatformConsoleRead();
  if (!gate.ok) return err('forbidden', NOT_AUTHORIZED);
  const parsed = countInput.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);
  try {
    return ok(await readMissingThumbnailCounts(parsed.data.organizationId));
  } catch (e) {
    return unexpectedActionError(e, 'actions.platform.item-thumbnails.count', {
      message: COUNT_UNREADABLE,
    });
  }
}
