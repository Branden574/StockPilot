'use server';

import {
  recoverAccountAccess,
  type AccountRecoveryRefusal,
  type AccountRecoverySteps,
} from '@/server/services/platform/account-recovery';

import { err, ok, type ActionErrorCode, type ActionResult } from '@stockpilot/core';

/**
 * RECOVER ACCOUNT ACCESS, as a Server Action: the press on the console's
 * Users tab. The rule: when a person can no longer pass the code step, a
 * platform administrator can clear the account's authenticators so the person
 * can sign in with their password and set up again. The service
 * (server/services/platform/account-recovery.ts) asks the console's gate with
 * a fresh code FIRST and checks everything else before it changes anything;
 * here its answer becomes the console's sentence. A stale code answers
 * details.reason 'aal2_required', so useStepUp() asks for the code in place
 * and presses once more. No sentence carries a session id, a factor or a code.
 */

const REFUSALS: Record<AccountRecoveryRefusal, { code: ActionErrorCode; message: string }> = {
  not_authorized: { code: 'forbidden', message: 'Not authorized.' },
  invalid: {
    code: 'validation_error',
    message: 'That request was not valid. Reload this page and try again.',
  },
  own_account: {
    code: 'forbidden',
    message: 'This is not used on your own account. Nothing was changed.',
  },
  protected_admin: {
    code: 'forbidden',
    message: "This is not used on a platform administrator's account. Nothing was changed.",
  },
  rate_limited: {
    code: 'validation_error',
    message: 'Too many recoveries in a short time. Wait a few minutes and try again. Nothing was changed.',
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
  passkeys_not_removed: {
    code: 'internal_error',
    message:
      "The account's passkeys could not be removed, so nothing else was changed either. Try again.",
  },
  authenticators_not_removed: {
    code: 'internal_error',
    message:
      "The account's authenticators could not be removed, so the person was not signed out. Try again.",
  },
};

export interface AccountRecoveryDone {
  message: string;
  /** False when a step after the first did not finish (the message says which). */
  complete: boolean;
  /** False when the account had no authenticator and nothing was changed. */
  changed: boolean;
}

/** What each step did, in the administrator's words; every gap is named. */
function doneMessage(steps: AccountRecoverySteps, email: string): { text: string; complete: boolean } {
  const parts: string[] = [];
  let complete = true;
  const n = steps.authenticatorsRemoved;
  const p = steps.passkeysRemoved;
  const removed = [
    n > 0 ? `${n} authenticator${n === 1 ? '' : 's'}` : null,
    p !== null && p > 0 ? `${p} passkey${p === 1 ? '' : 's'}` : null,
  ].filter((x): x is string => x !== null);
  parts.push(
    removed.length > 0 ? `Removed ${removed.join(' and ')}.` : 'The authenticators were removed.',
  );
  if (steps.authenticatorLeft) {
    complete = false;
    parts.push(
      'An authenticator could NOT be removed, so the person is still asked for a code: press Recover account access again.',
    );
  }
  if (steps.recoveryCodesCleared === null) {
    complete = false;
    parts.push(
      'The recovery codes could NOT be deleted; they open nothing until the person sets up an authenticator, and setting up recovery codes again replaces them.',
    );
  }
  if (steps.sessionsEnded) {
    parts.push('Signed out everywhere.');
  } else {
    complete = false;
    parts.push(
      'The sessions could NOT be ended: open Security details and press End all sessions.',
    );
  }
  if (steps.emailSent) {
    parts.push(`An email was sent to ${email}.`);
  } else if (steps.emailNotSentReason === 'authenticator_left') {
    complete = false;
    parts.push(
      `No email was sent to ${email} because an authenticator is still on the account; press Recover account access again, and the press that finishes sends it.`,
    );
  } else {
    complete = false;
    parts.push(
      `The email to ${email} could NOT be sent; tell the person to sign in with their password and set up again.`,
    );
  }
  if (!steps.recorded) {
    complete = false;
    parts.push('It could not be written to the platform audit trail.');
  }
  if (!steps.accountLogged) {
    complete = false;
    parts.push("It could not be written to the account's organization audit log.");
  }
  return { text: parts.join(' '), complete };
}

/** Clear one account's authenticators, confirmed by the typed address. */
export async function recoverAccountAccessAction(input: {
  targetUserId: string;
  confirmEmail: string;
}): Promise<ActionResult<AccountRecoveryDone>> {
  const res = await recoverAccountAccess(input);
  if (!res.ok) {
    if (res.code === 'not_authorized' && res.stepUp) {
      return err('forbidden', 'Enter your authenticator code to continue.', {
        code: res.code,
        reason: 'aal2_required',
      });
    }
    const mapped = REFUSALS[res.code];
    return err(mapped.code, mapped.message, { code: res.code });
  }
  if (!res.changed) {
    return ok({
      message:
        'This account has no authenticator or passkey, so nothing was changed. The person can already sign in with their password.',
      complete: true,
      changed: false,
    });
  }
  const done = doneMessage(res.steps, res.email);
  return ok({ message: done.text, complete: done.complete, changed: true });
}
