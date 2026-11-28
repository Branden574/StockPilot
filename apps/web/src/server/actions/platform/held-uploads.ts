'use server';

import { z } from 'zod';

import { checkPlatformAdmin, checkPlatformConsoleRead } from '@/lib/auth/platform-admin';
import { reportError } from '@/lib/error-reporter';
import {
  readHeldUploadHistoryView,
  readHeldUploads,
  releaseHeldUpload,
  removeHeldUpload,
  type HeldUploadActor,
  type HeldUploadHistoryRead,
  type HeldUploadsRead,
} from '@/server/services/platform/held-uploads';

import {
  err,
  HELD_RELEASE_CONFIRM_WORD,
  HELD_RELEASE_SENTENCE,
  HELD_REMOVE_CONFIRM_WORD,
  HELD_REMOVE_SENTENCE,
  HELD_UPLOAD_LIST_STATES,
  HELD_UPLOADS_WORDS,
  ok,
  type ActionResult,
  type HeldReleaseOutcome,
  type HeldRemoveOutcome,
} from '@stockpilot/core';

/**
 * THE CONSOLE'S HELD FILES (part 6, stage 6b): the section's reads and its
 * two presses. Never a preview, a download or a link: no action here
 * answers a byte, a key or a path of a held file.
 *
 * Reads (the next page, a file's history): checkPlatformConsoleRead() first,
 * the console page's own rule; every failure is the one fixed refusal and
 * nothing is read. Then the input, strictly.
 *
 * Presses (Release, Remove), in this order:
 *   1. checkPlatformAdmin({ requireStepUp: true }), first: an allowlisted,
 *      verified account on a session whose authenticator code is fresh, and
 *      no passkey bridge. A stale step-up answers details.reason
 *      'aal2_required', which lets useStepUp() ask for the code in place and
 *      press again. The actor is the pair Auth verified; a session whose id
 *      is not that id is refused, and nothing is read or written.
 *   2. The input, then the typed word (REMOVE or RELEASE), compared exactly.
 *   3. The press (server/services/platform/held-uploads.ts), whose answer is
 *      one outcome word and its sentence. The press is recorded in the held
 *      file's history by the database, and nowhere an organization reads
 *      (review MF2).
 */

const CURSOR =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const readInput = z
  .object({
    state: z.enum(HELD_UPLOAD_LIST_STATES),
    cursor: z.string().max(80).regex(CURSOR).nullable(),
  })
  .strict();

const historyInput = z.object({ id: z.string().uuid() }).strict();

const pressInput = z
  .object({
    id: z.string().uuid(),
    confirm: z.string().max(200),
  })
  .strict();

/** One page of held files (and the summary with the first page). Never throws. */
export async function readHeldUploadsAction(raw: unknown): Promise<HeldUploadsRead> {
  const gate = await checkPlatformConsoleRead();
  if (!gate.ok) return { ok: false };
  const parsed = readInput.safeParse(raw);
  if (!parsed.success) return { ok: false };
  return readHeldUploads({
    state: parsed.data.state,
    cursor: parsed.data.cursor,
    withCounts: parsed.data.cursor === null,
  });
}

/** One held file's history. Never throws. */
export async function readHeldUploadHistoryAction(raw: unknown): Promise<HeldUploadHistoryRead> {
  const gate = await checkPlatformConsoleRead();
  if (!gate.ok) return { ok: false, notFound: false };
  const parsed = historyInput.safeParse(raw);
  if (!parsed.success) return { ok: false, notFound: false };
  return readHeldUploadHistoryView(parsed.data.id);
}

export interface HeldUploadPressed<T extends string> {
  outcome: T;
  /** The outcome in the console's words. */
  message: string;
}

/** The press's gate: the admin and a fresh step-up, then the verified pair, then the input and the word. */
async function gatedPress(
  input: unknown,
  word: string,
  tag: string,
): Promise<
  { ok: true; actor: HeldUploadActor; id: string } | { ok: false; result: ActionResult<never> }
> {
  const gate = await checkPlatformAdmin({ requireStepUp: true });
  if (!gate.ok) {
    return {
      ok: false,
      result:
        gate.reason === 'aal2_required'
          ? err('forbidden', HELD_UPLOADS_WORDS.stepUpAgain, { reason: 'aal2_required' })
          : err('forbidden', HELD_UPLOADS_WORDS.notAuthorized),
    };
  }
  if (!gate.verifiedUserId || gate.verifiedUserId !== gate.session.userId) {
    await reportError(
      new Error('a held file press was refused: the verified id is not the session id'),
      {
        tag: `${tag}.actor_mismatch`,
      },
    );
    return { ok: false, result: err('forbidden', HELD_UPLOADS_WORDS.notAuthorized) };
  }
  const parsed = pressInput.safeParse(input);
  if (!parsed.success)
    return { ok: false, result: err('validation_error', HELD_UPLOADS_WORDS.invalid) };
  if (parsed.data.confirm !== word)
    return { ok: false, result: err('validation_error', HELD_UPLOADS_WORDS.wrongWord) };
  return {
    ok: true,
    actor: { userId: gate.verifiedUserId, email: gate.verifiedEmail },
    id: parsed.data.id,
  };
}

/** Release a held PO import file: check it again and put it back only if it now passes. */
export async function releaseHeldUploadAction(input: {
  id: string;
  confirm: string;
}): Promise<ActionResult<HeldUploadPressed<HeldReleaseOutcome>>> {
  const pressed = await gatedPress(
    input,
    HELD_RELEASE_CONFIRM_WORD,
    'actions.platform.held-uploads.release',
  );
  if (!pressed.ok) return pressed.result;
  const outcome = await releaseHeldUpload(pressed.actor, pressed.id);
  return ok({ outcome, message: HELD_RELEASE_SENTENCE[outcome] });
}

/** Remove a held file: delete its held copy and close it. */
export async function removeHeldUploadAction(input: {
  id: string;
  confirm: string;
}): Promise<ActionResult<HeldUploadPressed<HeldRemoveOutcome>>> {
  const pressed = await gatedPress(
    input,
    HELD_REMOVE_CONFIRM_WORD,
    'actions.platform.held-uploads.remove',
  );
  if (!pressed.ok) return pressed.result;
  const outcome = await removeHeldUpload(pressed.actor, pressed.id);
  return ok({ outcome, message: HELD_REMOVE_SENTENCE[outcome] });
}
