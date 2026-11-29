import 'server-only';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import {
  AUTO_RESPONSE_IN_FORCE_KEYS,
  AUTO_RESPONSE_KIND_FACTS,
  readAutoResponseInForceAnswer,
  type AutoResponseInForceRow,
  type AutoResponseKind,
} from '@stockpilot/core';

import { isArmed } from './armed';
import { autoResponseAdminList, callAutoResponse } from './calls';
import { autoResponseModeSignatureOk } from './mode-signature';

/**
 * WHETHER AN AUTOMATIC RESPONSE IS IN FORCE, read at the moment of use
 * (design 2.6; CONTRACT 4, requirements 1, 2 and 8). Each later enforcement
 * calls this where it would hold something back, never a copy of its own.
 * In this release NOTHING CALLS IT but its tests (auto-response.guard.test.ts).
 *
 * A restriction (it holds a person, a session or a source back) is in force
 * only when every check passes, read now, at every call:
 *   - this deployment's host setting is armed (isArmed);
 *   - platform_auto_response_in_force answers in force, on the primary, by
 *     POST, within its time limit, with the allowlist passed (the database
 *     then checks the kind is on under the epoch now, all-off, the admin);
 *   - its kind's signature verifies over the text the database wrote with the
 *     epoch now (so an on from before a restore never verifies), for the
 *     change the database names.
 * Anything else, including a time limit, an error and an answer it cannot
 * read, is NOT in force: a restriction fails open, toward the person.
 *
 * A preservation (it keeps a restore point, or holds an automatic deletion)
 * checks neither the host setting nor a signature: it stays in force while
 * acted, not undone and not expired, whatever the mode or all-off. It fails
 * the other way, toward keeping: when the read fails, times out or cannot be
 * read, the answer is "keep" (in force, not known), so nothing is deleted on
 * a read that did not answer.
 */

/** The read's time limit: past it, a restriction is not in force. */
export const AUTO_RESPONSE_IN_FORCE_TIMEOUT_MS = 2_500;

export type AutoResponseInForce =
  /** Hold back (a restriction), or keep (a preservation): the database's rows. */
  | { inForce: true; known: true; rows: AutoResponseInForceRow[] }
  /** A preservation whose read did not answer: keep, rows unknown. */
  | { inForce: true; known: false; rows: [] }
  /** Not in force, with the fixed word why. */
  | { inForce: false; why: string };

const REPORT_EVERY_MS = 60 * 60 * 1000;
const reported = new Map<string, number>();

function reportOnce(key: string, message: string, level: 'warning' | 'error'): void {
  const now = Date.now();
  const last = reported.get(key);
  if (last !== undefined && now - last < REPORT_EVERY_MS) return;
  reported.set(key, now);
  void reportError(new Error(message), {
    tag: 'auto-response.in-force',
    level,
    extra: { what: key },
  });
}

/**
 * A caller's mistake, not the database's weather (review S7): a target of the
 * wrong shape, or a refusal of the ask. An ERROR, so a wrong call (one that
 * would hold every organization's automatic deletion, say) is seen at once.
 */
const CALLER_MISTAKES = new Set(['not_a_target', 'not_a_kind']);

/** For this module's tests: forget the report times. */
export function __resetAutoResponseInForceForTests(): void {
  reported.clear();
}

function targetFits(kind: AutoResponseKind, target: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(target).sort().join(',');
  return AUTO_RESPONSE_IN_FORCE_KEYS[kind].some((set) => [...set].sort().join(',') === keys);
}

/**
 * Whether `kind` is in force for `target` now (the keys core's
 * AUTO_RESPONSE_IN_FORCE_KEYS names for the kind). Never throws.
 */
export async function autoResponseInForce(
  kind: AutoResponseKind,
  target: Readonly<Record<string, string>>,
): Promise<AutoResponseInForce> {
  const preservation = AUTO_RESPONSE_KIND_FACTS[kind]?.preservation === true;
  const keep = (why: string): AutoResponseInForce => {
    if (CALLER_MISTAKES.has(why)) {
      reportOnce(
        `preservation:${why}`,
        'An automatic response preservation was asked about wrongly; kept',
        'error',
      );
    } else {
      reportOnce(why, 'An automatic response preservation could not be read; kept', 'warning');
    }
    return { inForce: true, known: false, rows: [] };
  };
  const not = (why: string): AutoResponseInForce => {
    if (CALLER_MISTAKES.has(why)) {
      reportOnce(
        `restriction:${why}`,
        'An automatic response restriction was asked about wrongly; not in force',
        'error',
      );
    }
    return { inForce: false, why };
  };

  if (AUTO_RESPONSE_KIND_FACTS[kind] === undefined) return not('not_a_kind');
  if (!targetFits(kind, target)) {
    return preservation ? keep('not_a_target') : not('not_a_target');
  }
  // A restriction needs the host setting first: when it is not armed, nothing
  // is read and nothing is held back.
  if (!preservation && !isArmed()) return not('not_armed');

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return preservation ? keep('unavailable') : not('unavailable');
  }
  const list = autoResponseAdminList(() => env.STOCKPILOT_PLATFORM_ADMIN_EMAILS);
  const call = await callAutoResponse(AUTO_RESPONSE_IN_FORCE_TIMEOUT_MS, (signal) =>
    admin
      .rpc('platform_auto_response_in_force', {
        p_kind: kind,
        p_target: target,
        p_admin_emails: list,
      })
      .abortSignal(signal),
  );
  if (!call.ok) return preservation ? keep(call.failure) : not(call.failure);
  const answer = readAutoResponseInForceAnswer(call.data);
  if (answer === null) return preservation ? keep('unreadable') : not('unreadable');
  if (answer.refused !== null) return preservation ? keep(answer.refused) : not(answer.refused);
  if (answer.preservation !== preservation) {
    return preservation ? keep('unreadable') : not('unreadable');
  }
  if (!answer.inForce) return not(answer.whyNot ?? 'none');

  if (!preservation) {
    // Read again at the moment of use, and the signature over the database's
    // text of the change it names.
    if (!isArmed()) return not('not_armed');
    const signed = autoResponseModeSignatureOk({
      kind,
      payload: answer.kindSignedPayload,
      signature: answer.kindModeSignature,
      changeId: answer.kindModeChangeId,
    });
    if (!signed || answer.kindModeChangeId === null) return not('signature_invalid');
  }
  return { inForce: true, known: true, rows: answer.rows };
}
