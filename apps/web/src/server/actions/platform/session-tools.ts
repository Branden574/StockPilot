'use server';

import {
  endAllMemberSessions,
  endOneMemberSession,
  forceMemberPasswordReset,
  type ForcedResetSteps,
  type SessionToolRefusal,
  type SessionToolRefused,
} from '@/server/services/platform/session-tools';

import { err, ok, type ActionErrorCode, type ActionResult } from '@stockpilot/core';

/**
 * THE CONSOLE'S SESSION TOOLS, as Server Actions: the three presses on one
 * member's security details (components/platform/member-session-tools.tsx).
 * Each hands its input to its service (server/services/platform/
 * session-tools.ts), which asks the console's gate with a fresh code FIRST
 * and then checks everything else before it changes anything; here its answer
 * becomes the console's sentence. A stale code answers details.reason
 * 'aal2_required', so useStepUp() asks for the code in place and presses once
 * more. No sentence carries a session id, an address or a device name.
 */

/** Each refusal: its transport code and the sentence the admin reads. */
const REFUSALS: Record<SessionToolRefusal, { code: ActionErrorCode; message: string }> = {
  not_authorized: { code: 'forbidden', message: 'Not authorized.' },
  invalid: {
    code: 'validation_error',
    message: 'That request was not valid. Reload this page and try again.',
  },
  protected_admin: {
    code: 'forbidden',
    message: "These tools are not used on a platform administrator's account. Nothing was changed.",
  },
  not_member: {
    code: 'not_found',
    message: 'That person is not a member of this organization. Nothing was changed.',
  },
  not_checked: {
    code: 'internal_error',
    message: 'The account could not be checked, so nothing was changed. Try again.',
  },
  no_email: {
    code: 'validation_error',
    message: 'This account has no email address to confirm with. Nothing was changed.',
  },
  email_mismatch: {
    code: 'validation_error',
    message: "That is not this account's sign-in email address. Nothing was changed.",
  },
  email_differs: {
    code: 'conflict',
    message:
      "This account's profile email is not its sign-in email, so a reset email could go to the wrong place. Nothing was changed. Use End all sessions, or Disable the account on the Users tab.",
  },
  not_available: {
    code: 'internal_error',
    message:
      'This tool is not available yet: the database update it needs is not in place. Nothing was changed.',
  },
  session_not_listed: {
    code: 'conflict',
    message:
      "That session is no longer in this member's list. Nothing was changed. The list has been reloaded.",
  },
  already_ended: {
    code: 'conflict',
    message: 'That session had already ended. Nothing was recorded. The list has been reloaded.',
  },
  busy: {
    code: 'conflict',
    message: 'That session was busy, so it was not ended. Try again in a moment.',
  },
  end_failed: {
    code: 'internal_error',
    message: 'The sessions could not be ended. Nothing was changed. Try again.',
  },
  other_account: {
    code: 'internal_error',
    message:
      "The database's answer named another account, so nothing was recorded. This has been reported. Reload this page and check this member's sessions.",
  },
  password_not_replaced: {
    code: 'internal_error',
    message:
      'Nothing was changed: the password could not be replaced. Try again, or Disable the account on the Users tab.',
  },
};

function refusal(res: SessionToolRefused): ActionResult<never> {
  if (res.code === 'not_authorized' && res.stepUp) {
    return err('forbidden', 'Enter your authenticator code to continue.', {
      code: res.code,
      reason: 'aal2_required',
    });
  }
  const mapped = REFUSALS[res.code];
  return err(mapped.code, mapped.message, { code: res.code });
}

const NOT_RECORDED = ' It could not be written to the platform audit trail.';

/** What a press answers when it acted: the sentence, and whether every step it took finished. */
export interface SessionToolDone {
  message: string;
  /** False when a step after the first did not finish (the message says which). */
  complete: boolean;
}

/** T2a: end one session of the member, named by its row. */
export async function endMemberSessionAction(input: {
  organizationId: string;
  userId: string;
  session: { ref: string; signedInAt: string | null };
}): Promise<ActionResult<SessionToolDone>> {
  const res = await endOneMemberSession(input);
  if (!res.ok) return refusal(res);
  return ok({
    message:
      'Session ended. It can no longer be renewed; the device is signed out within about an hour.' +
      (res.recorded ? '' : NOT_RECORDED),
    complete: res.recorded,
  });
}

/** T2b: end every session of the member, confirmed by the typed address. */
export async function endAllMemberSessionsAction(input: {
  organizationId: string;
  userId: string;
  confirmEmail: string;
}): Promise<ActionResult<SessionToolDone>> {
  const res = await endAllMemberSessions(input);
  if (!res.ok) return refusal(res);
  if (res.ended === 0) {
    return ok({
      message: 'No session was active, so nothing was ended or recorded.',
      complete: true,
    });
  }
  return ok({
    message:
      `${res.ended} session${res.ended === 1 ? '' : 's'} ended. They can no longer be renewed; ` +
      'each device is signed out within about an hour. The password was not changed.' +
      (res.recorded ? '' : NOT_RECORDED),
    complete: res.recorded,
  });
}

/** The three steps of a forced reset, in the admin's words, each as it happened. */
function forcedResetMessage(steps: ForcedResetSteps, email: string, recorded: boolean): string {
  const parts = [
    'The password was replaced with one nobody knows, so the old one no longer works.',
  ];
  if (steps.sessionsEnded) {
    const n = steps.sessionsCount ?? 0;
    parts.push(
      n === 0
        ? 'No session was active.'
        : `${n} session${n === 1 ? '' : 's'} ended; each device is signed out within about an hour.`,
    );
  } else {
    parts.push('The sessions could NOT be ended: press End all sessions.');
  }
  parts.push(
    steps.resetEmailSent
      ? `A password-reset email was sent to ${email}.`
      : 'The reset email could NOT be sent: press Send password reset on the Users tab, or they cannot set a new password.',
  );
  if (!recorded) parts.push(NOT_RECORDED.trim());
  return parts.join(' ');
}

/** T3: sign the member out everywhere and require a new password, confirmed by the typed address. */
export async function forceMemberPasswordResetAction(input: {
  organizationId: string;
  userId: string;
  confirmEmail: string;
}): Promise<ActionResult<SessionToolDone & { steps: ForcedResetSteps }>> {
  const res = await forceMemberPasswordReset(input);
  if (!res.ok) return refusal(res);
  return ok({
    message: forcedResetMessage(res.steps, res.email, res.recorded),
    complete: res.steps.sessionsEnded && res.steps.resetEmailSent && res.recorded,
    steps: res.steps,
  });
}
