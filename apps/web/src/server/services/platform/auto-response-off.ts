import 'server-only';

import { checkPlatformAdmin, checkPlatformConsoleRead } from '@/lib/auth/platform-admin';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { callAutoResponse, withinAutoResponseLimit } from '@/server/security/auto-response/calls';

import {
  AUTO_RESPONSE_WORDS,
  readAutoResponseSetAnswer,
  type AutoResponseOffAnswer,
} from '@stockpilot/core';

/**
 * THE ALL-OFF PRESS (part 5, stage 5, release S5-R1; review M1): one tap, no
 * code, and it must work whatever else the console is doing. Reached only from
 * its own route, app/api/platform/auto-response/off/route.ts, which checks the
 * origin, the cookie session and its authenticator code first, and bounds the
 * whole press by AUTO_RESPONSE_OFF_DEADLINE_MS (core).
 *
 * The gate is the one-tap presses' gate (server/actions/platform/
 * auto-response.ts): the console's own rule (checkPlatformConsoleRead: the
 * allowlist and AAL2 outright, no bridge), then the verified actor
 * (checkPlatformAdmin without a fresh code), whose id must be the session's
 * and the route's. Then ONE call of the setter's safe direction (all_off =
 * true, no expected value, no step-up), which takes no lock of the decisions.
 *
 * NOTHING HERE WAITS WITHOUT A LIMIT: each gate step at most
 * AUTO_RESPONSE_OFF_STEP_MS, the setter's call at most
 * AUTO_RESPONSE_OFF_CALL_MS, a report at most REPORT_MS, and never past the
 * press's deadline (auto-response.guard.test.ts reads every await here).
 * A step that does not answer in time is the runbook's words ("turn it off
 * from the database"); a refused gate says so in words that say what to do.
 * Never throws.
 */

/** One gate step at most (an Auth read, a table read). */
export const AUTO_RESPONSE_OFF_STEP_MS = 2_500;
/** The setter's one call at most. */
export const AUTO_RESPONSE_OFF_CALL_MS = 4_000;
/** A report at most: it never holds the press. */
const REPORT_MS = 500;

const W = AUTO_RESPONSE_WORDS;
const TAG = 'platform.auto-response.all_off';

export const AUTO_RESPONSE_OFF_REFUSED: AutoResponseOffAnswer = {
  ok: false,
  reason: 'refused',
  message: W.offRefused,
};
export const AUTO_RESPONSE_OFF_FAILED: AutoResponseOffAnswer = {
  ok: false,
  reason: 'failed',
  message: W.failedOff,
};

/**
 * Turn all automatic response off for the platform admin of this session
 * (`sessionUserId`, the id the route's own getUser read), before `deadline`
 * (a Date.now() time). Never throws.
 */
export async function turnAllAutoResponseOff(input: {
  sessionUserId: string;
  deadline: number;
}): Promise<AutoResponseOffAnswer> {
  const left = (most: number) => Math.max(0, Math.min(most, input.deadline - Date.now()));
  const report = async (message: string, extra: Record<string, string>) => {
    await withinAutoResponseLimit(
      left(REPORT_MS),
      reportError(new Error(message), { tag: TAG, level: 'warning', extra }),
    );
  };

  const read = await withinAutoResponseLimit(
    left(AUTO_RESPONSE_OFF_STEP_MS),
    checkPlatformConsoleRead(),
  );
  if (!read.ok) return AUTO_RESPONSE_OFF_FAILED;
  if (!read.value.ok) return AUTO_RESPONSE_OFF_REFUSED;
  const check = await withinAutoResponseLimit(
    left(AUTO_RESPONSE_OFF_STEP_MS),
    checkPlatformAdmin({}),
  );
  if (!check.ok) return AUTO_RESPONSE_OFF_FAILED;
  if (!check.value.ok) return AUTO_RESPONSE_OFF_REFUSED;
  const actorId = check.value.verifiedUserId;
  if (!actorId || actorId !== check.value.session.userId || actorId !== input.sessionUserId) {
    await report('the all-off press was refused: the verified id is not the session id', {
      step: 'actor',
    });
    return AUTO_RESPONSE_OFF_REFUSED;
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return AUTO_RESPONSE_OFF_FAILED;
  }
  const call = await callAutoResponse(left(AUTO_RESPONSE_OFF_CALL_MS), (signal) =>
    admin
      .rpc('platform_auto_response_set', {
        p_actor_user_id: actorId,
        p_name: 'all_off',
        p_kind: null,
        p_value: true,
        p_expected: null,
        p_step_up_at: null,
        p_review_ref: null,
        p_signature: null,
        p_change_id: null,
        p_changed_at: null,
      })
      .abortSignal(signal),
  );
  if (!call.ok) {
    await report(`all automatic response could not be turned off (${call.code})`, {
      code: call.code,
    });
    return AUTO_RESPONSE_OFF_FAILED;
  }
  const answer = readAutoResponseSetAnswer(call.data);
  if (answer === null) {
    await report('the setter answered a shape this build does not read', { step: 'answer' });
    return AUTO_RESPONSE_OFF_FAILED;
  }
  if (answer.refused === 'unchanged') {
    return { ok: true, changed: false, message: W.turnAllOffAlready };
  }
  if (answer.refused !== null) {
    await report('the setter refused the all-off press', { refused: answer.refused });
    return AUTO_RESPONSE_OFF_FAILED;
  }
  return { ok: true, changed: true, message: W.turnAllOffDone };
}
