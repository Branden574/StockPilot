'use server';

import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { checkPlatformAdmin, checkPlatformConsoleRead } from '@/lib/auth/platform-admin';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { callAutoResponse } from '@/server/security/auto-response/calls';
import { signAutoResponseModeOn } from '@/server/security/auto-response/mode-signature';
import {
  readAutoResponseConsole,
  type AutoResponseConsoleRead,
} from '@/server/services/platform/auto-response';

import {
  AUTO_RESPONSE_ARM_WORD,
  AUTO_RESPONSE_KIND_CAP_NAMES,
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_MODES,
  AUTO_RESPONSE_OUTCOMES,
  AUTO_RESPONSE_REVIEW_REF,
  AUTO_RESPONSE_SET_REFUSAL_WORDS,
  AUTO_RESPONSE_STATE_CAP_NAMES,
  AUTO_RESPONSE_UNDO_ALL_WORD,
  AUTO_RESPONSE_UNDO_REFUSAL_WORDS,
  AUTO_RESPONSE_WORDS,
  autoResponseCapChangeNeedsCode,
  autoResponseCapRange,
  autoResponseModeChangeNeeds,
  autoResponseSignedPayload,
  autoResponseUndoNeedsCode,
  err,
  isAutoResponseKindCapName,
  ok,
  readAutoResponseKindsRead,
  readAutoResponseSetAnswer,
  readAutoResponseUndoAnswer,
  type ActionResult,
  type AutoResponseKind,
  type AutoResponseSetRefusal,
  type AutoResponseUndoRefusal,
} from '@stockpilot/core';

/**
 * AUTOMATIC RESPONSE'S CONSOLE PRESSES (part 5, stage 5, release S5-R1):
 * every press of the "Automatic response" section on /platform/security, and
 * its read. Nothing here acts on anyone: each press changes one of
 * automatic response's own settings, or undoes a decision, through the
 * database's setter (platform_auto_response_set) or undo
 * (platform_auto_response_undo), which write their own record first (the
 * change row, the undone follow-up). Nothing is written to any
 * organization's audit log, and no platform audit word is added.
 *
 * The gates, by what the press is (the setter holds the same rules itself,
 * and refuses a press the console let through by mistake):
 *   - THE ALL-OFF PRESS: one tap, no code. The console's own rule
 *     (checkPlatformConsoleRead: the allowlist and AAL2 outright) and the
 *     verified actor (checkPlatformAdmin without the fresh code), then the
 *     setter's safe direction, which takes no lock of the decisions and
 *     never waits on one. One call with a short time limit; its answer is
 *     shown at once.
 *   - One tap, no code: off to record only, lowering a mode or a cap (but a
 *     preservation's), undoing a restriction. The same two checks.
 *   - A fresh code: releasing all-off (and the typed word ARM), a resume,
 *     raising a cap, lowering a preservation's mode or cap or its runaway
 *     bound, undoing a preservation, undoing everything in force (and the
 *     typed word UNDO), and an on (and the kind's name typed out and a
 *     review reference). checkPlatformAdmin({ requireStepUp: true }), as the
 *     passkey switches: a stale code answers details.reason 'aal2_required'
 *     so the panel asks for the code in place and presses again. The time
 *     the code was entered goes to the setter, which checks its age itself.
 *   - Every press: the actor is the id Auth verified; a session whose id is
 *     not that id is refused.
 *   - AN ON is signed here, over the text the database will write back: the
 *     kind, the time it is signed at, the actor, a new change id, and the
 *     database's epoch read in this same request (kinds_read). No epoch: no
 *     on is offered and none is signed.
 *   - Every press says what it was in, at most, the setting's value it saw
 *     (a compare-and-set): when it moved, the setter answers
 *     changed_by_someone_else and nothing changes.
 * The setter's and the undo's refusals are answered in plain words (core's
 * AUTO_RESPONSE_SET_REFUSAL_WORDS); its step_up_stale is the code prompt.
 */

const W = AUTO_RESPONSE_WORDS;
/** A press's time limit. The all-off press is a single short call. */
const PRESS_TIMEOUT_MS = 5_000;
const ALL_OFF_TIMEOUT_MS = 4_000;
const TAG = 'actions.platform.auto-response';

const kindSchema = z.enum(AUTO_RESPONSE_KINDS);
const modeSchema = z.enum(AUTO_RESPONSE_MODES);

const readInput = z
  .object({
    kind: kindSchema.nullable(),
    outcome: z.enum(AUTO_RESPONSE_OUTCOMES).nullable(),
    limit: z.number().int().min(1).max(200),
  })
  .strict();
const wordInput = z.object({ confirm: z.string().max(40) }).strict();
const modeInput = z
  .object({
    kind: kindSchema,
    from: modeSchema,
    to: modeSchema,
    typedKind: z.string().max(60).optional(),
    reviewRef: z.string().max(20).optional(),
  })
  .strict();
const resumeInput = z.object({ kind: kindSchema }).strict();
const capInput = z
  .object({
    kind: kindSchema.nullable(),
    name: z.enum([...AUTO_RESPONSE_KIND_CAP_NAMES, ...AUTO_RESPONSE_STATE_CAP_NAMES]),
    from: z.number().int().min(0).max(99_999_999),
    to: z.number().int().min(0).max(99_999_999),
  })
  .strict();
const undoInput = z.object({ responseId: z.string().uuid(), kind: kindSchema }).strict();

/** What a press answers: whether it changed, and its words. */
export interface AutoResponsePressed {
  changed: boolean;
  /** The database's refusal word, when it refused. */
  refused: AutoResponseSetRefusal | AutoResponseUndoRefusal | null;
  message: string;
  /** Undo only: how many were undone. */
  undone?: number;
}

type Gate =
  | { ok: true; actorId: string; stepUpAt: string | null }
  | { ok: false; result: ActionResult<never> };

/** The press's gate: a fresh code, or the console's own rule for a one-tap press. */
async function gate(freshCode: boolean, tag: string): Promise<Gate> {
  if (!freshCode) {
    const read = await checkPlatformConsoleRead();
    if (!read.ok) return { ok: false, result: err('forbidden', W.notAuthorized) };
  }
  const check = await checkPlatformAdmin(freshCode ? { requireStepUp: true } : {});
  if (!check.ok) {
    return {
      ok: false,
      result:
        check.reason === 'aal2_required'
          ? err('forbidden', W.stepUpAgain, { reason: 'aal2_required' })
          : err('forbidden', W.notAuthorized),
    };
  }
  if (!check.verifiedUserId || check.verifiedUserId !== check.session.userId) {
    await reportError(
      new Error('an automatic response press was refused: the verified id is not the session id'),
      {
        tag: `${tag}.actor_mismatch`,
      },
    );
    return { ok: false, result: err('forbidden', W.notAuthorized) };
  }
  if (freshCode && !check.stepUpAt) {
    return { ok: false, result: err('forbidden', W.stepUpAgain, { reason: 'aal2_required' }) };
  }
  return {
    ok: true,
    actorId: check.verifiedUserId,
    stepUpAt: freshCode ? (check.stepUpAt ?? null) : null,
  };
}

interface SetArgs {
  name: string;
  kind: AutoResponseKind | null;
  value: unknown;
  expected: unknown;
  reviewRef?: string | null;
  signature?: string | null;
  changeId?: string | null;
  changedAt?: string | null;
}

/** One call of the setter, and its answer as a press's. */
async function set(
  g: { actorId: string; stepUpAt: string | null },
  a: SetArgs,
  ms: number,
  tag: string,
): Promise<ActionResult<AutoResponsePressed>> {
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return err('internal_error', W.failed);
  }
  const call = await callAutoResponse(ms, (signal) =>
    admin
      .rpc('platform_auto_response_set', {
        p_actor_user_id: g.actorId,
        p_name: a.name,
        p_kind: a.kind,
        p_value: a.value,
        p_expected: a.expected,
        p_step_up_at: g.stepUpAt,
        p_review_ref: a.reviewRef ?? null,
        p_signature: a.signature ?? null,
        p_change_id: a.changeId ?? null,
        p_changed_at: a.changedAt ?? null,
      })
      .abortSignal(signal),
  );
  if (!call.ok) {
    await reportError(
      new Error(`an automatic response setting could not be changed (${call.code})`),
      {
        tag,
        level: 'warning',
        extra: { code: call.code, name: a.name },
      },
    );
    return err('internal_error', a.name === 'all_off' && a.value === true ? W.failedOff : W.failed);
  }
  const answer = readAutoResponseSetAnswer(call.data);
  if (answer === null) {
    await reportError(
      new Error('the automatic response setter answered a shape this build does not read'),
      {
        tag,
        level: 'warning',
      },
    );
    return err('internal_error', W.failed);
  }
  if (answer.refused === 'step_up_stale') {
    return err('forbidden', W.stepUpAgain, { reason: 'aal2_required' });
  }
  if (answer.refused !== null) {
    return ok({
      changed: false,
      refused: answer.refused,
      message: AUTO_RESPONSE_SET_REFUSAL_WORDS[answer.refused],
    });
  }
  return ok({ changed: true, refused: null, message: W.recorded });
}

/** The console's read (a filter, or the next page). Never throws. */
export async function readAutoResponseAction(raw: unknown): Promise<AutoResponseConsoleRead> {
  const read = await checkPlatformConsoleRead();
  if (!read.ok) return { ok: false };
  const parsed = readInput.safeParse(raw);
  if (!parsed.success) return { ok: false };
  return readAutoResponseConsole(parsed.data);
}

/**
 * TURN ALL AUTOMATIC RESPONSE OFF: one tap, no code, never waits on a
 * decision (the setter's safe direction). Already off is said as such.
 */
export async function turnAllAutoResponseOffAction(): Promise<ActionResult<AutoResponsePressed>> {
  const tag = `${TAG}.all_off`;
  const g = await gate(false, tag);
  if (!g.ok) return g.result;
  const res = await set(
    g,
    { name: 'all_off', kind: null, value: true, expected: null },
    ALL_OFF_TIMEOUT_MS,
    tag,
  );
  if (res.ok && res.data.refused === 'unchanged') {
    return ok({ ...res.data, message: W.turnAllOffAlready });
  }
  if (res.ok && res.data.changed) return ok({ ...res.data, message: W.turnAllOffDone });
  return res;
}

/** Turn automatic response back on: a fresh code and the typed word ARM. */
export async function releaseAllOffAction(
  raw: unknown,
): Promise<ActionResult<AutoResponsePressed>> {
  const tag = `${TAG}.release`;
  const g = await gate(true, tag);
  if (!g.ok) return g.result;
  const parsed = wordInput.safeParse(raw);
  if (!parsed.success) return err('validation_error', W.invalid);
  if (parsed.data.confirm !== AUTO_RESPONSE_ARM_WORD) return err('validation_error', W.wrongWord);
  return set(
    g,
    { name: 'all_off', kind: null, value: false, expected: true },
    PRESS_TIMEOUT_MS,
    tag,
  );
}

/**
 * A kind's mode. Off to record only and lowering: one tap (a preservation's
 * lowering needs a fresh code). On: a fresh code, the kind's name typed out,
 * a review reference, and the signature made here over the epoch read now.
 */
export async function setAutoResponseModeAction(
  raw: unknown,
): Promise<ActionResult<AutoResponsePressed>> {
  const tag = `${TAG}.mode`;
  const parsed = modeInput.safeParse(raw);
  if (!parsed.success) return err('validation_error', W.invalid);
  const { kind, from, to } = parsed.data;
  const needs = autoResponseModeChangeNeeds(kind, from, to);
  if (!needs.offered) return err('validation_error', W.invalid);
  const g = await gate(needs.freshCode, tag);
  if (!g.ok) return g.result;
  if (to !== 'on') {
    return set(g, { name: 'mode', kind, value: to, expected: from }, PRESS_TIMEOUT_MS, tag);
  }

  if (parsed.data.typedKind !== kind) return err('validation_error', W.wrongWord);
  const reviewRef = parsed.data.reviewRef ?? '';
  if (!AUTO_RESPONSE_REVIEW_REF.test(reviewRef)) {
    return ok({
      changed: false,
      refused: 'no_review',
      message: AUTO_RESPONSE_SET_REFUSAL_WORDS.no_review,
    });
  }
  // The database's epoch, read in this same request: the signature covers it.
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return err('internal_error', W.failed);
  }
  const kinds = await callAutoResponse(PRESS_TIMEOUT_MS, (signal) =>
    admin.rpc('platform_auto_response_kinds_read').abortSignal(signal),
  );
  const read = kinds.ok ? readAutoResponseKindsRead(kinds.data) : null;
  if (read === null) return err('internal_error', W.failed);
  if (read.clusterEpoch === null) {
    return ok({ changed: false, refused: 'no_epoch', message: W.noEpochForOn });
  }
  const changeId = randomUUID();
  const changedAt = new Date(Date.now()).toISOString();
  const payload = autoResponseSignedPayload({
    kind,
    changedAt,
    actorUserId: g.actorId,
    changeId,
    clusterEpoch: read.clusterEpoch,
  });
  const signature = payload === null ? null : signAutoResponseModeOn(payload);
  if (signature === null) {
    return ok({
      changed: false,
      refused: 'no_signature',
      message: AUTO_RESPONSE_SET_REFUSAL_WORDS.no_signature,
    });
  }
  return set(
    g,
    { name: 'mode', kind, value: 'on', expected: from, reviewRef, signature, changeId, changedAt },
    PRESS_TIMEOUT_MS,
    tag,
  );
}

/** Resume a kind its limit stopped: a fresh code. */
export async function resumeAutoResponseKindAction(
  raw: unknown,
): Promise<ActionResult<AutoResponsePressed>> {
  const tag = `${TAG}.resume`;
  const parsed = resumeInput.safeParse(raw);
  if (!parsed.success) return err('validation_error', W.invalid);
  const g = await gate(true, tag);
  if (!g.ok) return g.result;
  return set(
    g,
    { name: 'resume', kind: parsed.data.kind, value: null, expected: null },
    PRESS_TIMEOUT_MS,
    tag,
  );
}

/** A limit: raising needs a fresh code; lowering is one tap but a preservation's. */
export async function setAutoResponseCapAction(
  raw: unknown,
): Promise<ActionResult<AutoResponsePressed>> {
  const tag = `${TAG}.cap`;
  const parsed = capInput.safeParse(raw);
  if (!parsed.success) return err('validation_error', W.invalid);
  const { kind, name, from, to } = parsed.data;
  // A kind's limit takes its kind; a shared limit takes none.
  if ((kind === null) === isAutoResponseKindCapName(name))
    return err('validation_error', W.invalid);
  const range = autoResponseCapRange(kind, name);
  if (range === null) return err('validation_error', W.invalid);
  if (to === from)
    return ok({
      changed: false,
      refused: 'unchanged',
      message: AUTO_RESPONSE_SET_REFUSAL_WORDS.unchanged,
    });
  const g = await gate(autoResponseCapChangeNeedsCode(kind, name, from, to), tag);
  if (!g.ok) return g.result;
  return set(g, { name, kind, value: to, expected: from }, PRESS_TIMEOUT_MS, tag);
}

async function undo(
  g: { actorId: string; stepUpAt: string | null },
  responseId: string | null,
  tag: string,
): Promise<ActionResult<AutoResponsePressed>> {
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return err('internal_error', W.failed);
  }
  const call = await callAutoResponse(PRESS_TIMEOUT_MS, (signal) =>
    admin
      .rpc('platform_auto_response_undo', {
        p_actor_user_id: g.actorId,
        p_response_id: responseId,
        p_step_up_at: g.stepUpAt,
      })
      .abortSignal(signal),
  );
  if (!call.ok) {
    await reportError(new Error(`an automatic response undo could not be done (${call.code})`), {
      tag,
      level: 'warning',
      extra: { code: call.code },
    });
    return err('internal_error', W.failed);
  }
  const answer = readAutoResponseUndoAnswer(call.data);
  if (answer === null) return err('internal_error', W.failed);
  if (answer.refused === 'step_up_stale') {
    return err('forbidden', W.stepUpAgain, { reason: 'aal2_required' });
  }
  if (answer.refused !== null) {
    return ok({
      changed: false,
      refused: answer.refused,
      message: AUTO_RESPONSE_UNDO_REFUSAL_WORDS[answer.refused],
      undone: 0,
    });
  }
  return ok({
    changed: answer.undone > 0,
    refused: null,
    message: W.recorded,
    undone: answer.undone,
  });
}

/** Undo one decision: a restriction in one tap, a preservation with a fresh code. */
export async function undoAutoResponseAction(
  raw: unknown,
): Promise<ActionResult<AutoResponsePressed>> {
  const tag = `${TAG}.undo`;
  const parsed = undoInput.safeParse(raw);
  if (!parsed.success) return err('validation_error', W.invalid);
  const g = await gate(autoResponseUndoNeedsCode(parsed.data.kind), tag);
  if (!g.ok) return g.result;
  return undo(g, parsed.data.responseId, tag);
}

/** Undo everything in force: a fresh code and the typed word UNDO. */
export async function undoEverythingInForceAction(
  raw: unknown,
): Promise<ActionResult<AutoResponsePressed>> {
  const tag = `${TAG}.undo_all`;
  const g = await gate(true, tag);
  if (!g.ok) return g.result;
  const parsed = wordInput.safeParse(raw);
  if (!parsed.success) return err('validation_error', W.invalid);
  if (parsed.data.confirm !== AUTO_RESPONSE_UNDO_ALL_WORD)
    return err('validation_error', W.wrongWord);
  return undo(g, null, tag);
}
