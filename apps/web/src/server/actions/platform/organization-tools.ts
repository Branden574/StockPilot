'use server';

import {
  pauseOrgApiKey,
  releaseOrgApiKey,
  requireOrgAuthenticator,
  restoreOrgAuthenticatorRule,
  revokeOrgApiKey,
  type OrgToolRefusal,
  type OrgToolRefused,
  type PauseLength,
} from '@/server/services/platform/organization-tools';

import {
  briefingPolicyLabel,
  err,
  ok,
  type ActionErrorCode,
  type ActionResult,
} from '@stockpilot/core';

/**
 * THE CONSOLE'S ORGANIZATION TOOLS, as Server Actions: the five presses on
 * one organization's security details (components/platform/
 * organization-tools.tsx). Each hands its input to its service
 * (server/services/platform/organization-tools.ts), which asks the console's
 * gate with a fresh code FIRST and then checks everything else before it
 * changes anything; here its answer becomes the console's sentence. A stale
 * code answers details.reason 'aal2_required', so useStepUp() asks for the
 * code in place and presses once more. No sentence carries a key, its hash
 * or a time (the page shows the times, in the viewer's zone).
 */

const RELOADED = 'The page has been reloaded.';

export type { PauseLength };

/** Each refusal: its transport code and the sentence the admin reads. */
const REFUSALS: Record<OrgToolRefusal, { code: ActionErrorCode; message: string }> = {
  not_authorized: { code: 'forbidden', message: 'Not authorized.' },
  invalid: {
    code: 'validation_error',
    message: 'That request was not valid. Reload this page and try again.',
  },
  not_checked: {
    code: 'internal_error',
    message: 'It could not be checked first, so nothing was changed. Try again.',
  },
  key_not_found: {
    code: 'not_found',
    message: `That API key is not one of this organization's keys. Nothing was changed. ${RELOADED}`,
  },
  org_not_found: {
    code: 'not_found',
    message: 'This organization was not found. Nothing was changed.',
  },
  key_revoked: {
    code: 'conflict',
    message: `This key is revoked, so nothing was changed. ${RELOADED}`,
  },
  key_expired: {
    code: 'conflict',
    message: `This key's expiry has already passed (it expired, or the platform paused it the earlier way), so it was not paused. Nothing was changed. ${RELOADED}`,
  },
  already_paused: {
    code: 'conflict',
    message: `This key is already paused by the platform. Nothing was changed. ${RELOADED}`,
  },
  not_paused: {
    code: 'conflict',
    message: `This key is not paused by the platform, so there is nothing to release. Nothing was changed. ${RELOADED}`,
  },
  revoked_since_pause: {
    code: 'conflict',
    message: `This key was revoked after it was paused, so it stays revoked, and the pause stays on it as the record of it. Nothing was changed. ${RELOADED}`,
  },
  expiry_changed: {
    code: 'conflict',
    message: `This key's expiry was changed after the platform paused it, so the earlier expiry was not put back. Nothing was changed. ${RELOADED}`,
  },
  prefix_mismatch: {
    code: 'validation_error',
    message: "That is not this key's prefix. Nothing was changed.",
  },
  already_revoked: {
    code: 'conflict',
    message: `This key was already revoked. Nothing was changed or recorded. ${RELOADED}`,
  },
  name_mismatch: {
    code: 'validation_error',
    message: "That is not this organization's name. Nothing was changed.",
  },
  already_required: {
    code: 'conflict',
    message: `Everyone in this organization must already use an authenticator. Nothing was changed. ${RELOADED}`,
  },
  not_raised: {
    code: 'conflict',
    message: `The platform has no raise of this rule to undo (it was never raised here, or it was already restored). Nothing was changed. ${RELOADED}`,
  },
  policy_changed: {
    code: 'conflict',
    message: `The rule was changed in the organization after the platform raised it, so it was not restored. Nothing was changed. ${RELOADED}`,
  },
  busy: {
    code: 'conflict',
    message:
      'The key was being changed by something else at the same moment, so nothing was changed. Wait a few seconds and press again.',
  },
  changed: {
    code: 'conflict',
    message: `It changed while you were pressing, so nothing was changed. ${RELOADED} Check it, and press again if it is still needed.`,
  },
  not_available: {
    code: 'internal_error',
    message:
      'This tool is not available: the database update it needs is not in place. Nothing was changed.',
  },
  record_refused: {
    code: 'internal_error',
    message:
      'The platform audit trail refused the record of this change, so nothing was changed. Try again.',
  },
  record_no_answer: {
    code: 'internal_error',
    message:
      'No answer came back from the platform audit trail, so nothing was changed. A record of the attempt may exist. Try again.',
  },
  write_failed: {
    code: 'internal_error',
    message: 'The database refused the change, so nothing was changed. Try again.',
  },
  pause_unknown: {
    code: 'internal_error',
    message:
      'No answer came back, so it is not known whether the key was paused. It may or may not have been. Reload this page: the key shows as Paused if it was, and you can release it there.',
  },
  release_unknown: {
    code: 'internal_error',
    message:
      'No answer came back, so it is not known whether the key was released. It may or may not have been. Reload this page: the key still shows as Paused if it was not.',
  },
  revoke_unknown: {
    code: 'internal_error',
    message:
      'No answer came back, so it is not known whether the key was revoked. It may or may not have been. Reload this page: the key shows as Revoked if it was; if not, press Revoke key again.',
  },
  require_unknown: {
    code: 'internal_error',
    message:
      'No answer came back, so it is not known whether the rule was raised. It may or may not have been. Reload this page: the rule shows as Required for everyone if it was.',
  },
  restore_unknown: {
    code: 'internal_error',
    message:
      'No answer came back, so it is not known whether the rule was restored. It may or may not have been. Reload this page to see the rule as it is now.',
  },
};

/** Refusals of a press that gave no answer: the attempt's record is said, never hidden. */
const UNKNOWN_OUTCOMES = new Set<OrgToolRefusal>([
  'pause_unknown',
  'release_unknown',
  'revoke_unknown',
  'require_unknown',
  'restore_unknown',
]);

function refusal(res: OrgToolRefused): ActionResult<never> {
  if (res.code === 'not_authorized' && res.stepUp) {
    return err('forbidden', 'Enter your authenticator code to continue.', {
      code: res.code,
      reason: 'aal2_required',
    });
  }
  const mapped = REFUSALS[res.code];
  const note =
    UNKNOWN_OUTCOMES.has(res.code) && res.recorded === false
      ? ' The attempt could not be written to the platform audit trail.'
      : '';
  return err(mapped.code, mapped.message + note, { code: res.code });
}

const NOT_RECORDED = ' It could not be written to the platform audit trail.';

/**
 * What the presses that act FIRST say when their record could not be written
 * afterwards: the change stands, so the admin is told plainly not to press
 * again.
 */
const ACTED_NOT_RECORDED =
  ' The record of it could not be written to the platform audit trail. Press nothing again: the change stands.';

/** What a press answers when it acted: the sentence, and whether every step finished. */
export interface OrgToolDone {
  message: string;
  /** False when its record could not be written (the message says so). */
  complete: boolean;
}

function done(message: string, recorded: boolean, unrecorded = NOT_RECORDED): OrgToolDone {
  return { message: message + (recorded ? '' : unrecorded), complete: recorded };
}

/**
 * A record written after its change whose answer never came back: it may
 * have landed, so it is not written again, and the admin is told so.
 */
function unconfirmedNote(what: string): string {
  return ` No answer came back from the platform audit trail, so the record of it may not have been written. Press nothing again: the ${what} stands.`;
}

/** Done, for a press whose record was written after its change (recordAfter). */
function doneAfter(
  message: string,
  res: { recorded: boolean; recordUnconfirmed: boolean },
  unrecorded: string,
  what: string,
): OrgToolDone {
  if (!res.recorded && res.recordUnconfirmed) {
    return { message: message + unconfirmedNote(what), complete: false };
  }
  return done(message, res.recorded, unrecorded);
}

/** The rule in the words the organization's own settings page uses. */
function ruleWords(policy: string): string {
  return briefingPolicyLabel(policy) ?? policy;
}

/** T4: pause one API key, until released or for a fixed length (no time in the sentence: the page shows it). */
export async function pauseOrgApiKeyAction(input: {
  organizationId: string;
  keyId: string;
  length?: PauseLength;
}): Promise<ActionResult<OrgToolDone>> {
  const res = await pauseOrgApiKey(input);
  if (!res.ok) return refusal(res);
  return ok(
    doneAfter(
      res.pausedUntil === null
        ? 'Key paused. The public API answers "API key expired." to it from its next request, until you release it.'
        : 'Key paused. The public API answers "API key expired." to it from its next request. It is released automatically within about 5 minutes after the end shown on this page, or earlier if you release it.',
      res,
      ' The key IS paused, but the record of it could not be written to the platform audit trail. Press nothing again: the pause stands.',
      'pause',
    ),
  );
}

/** T4: release a key the platform paused. */
export async function releaseOrgApiKeyAction(input: {
  organizationId: string;
  keyId: string;
}): Promise<ActionResult<OrgToolDone>> {
  const res = await releaseOrgApiKey(input);
  if (!res.ok) return refusal(res);
  const message = res.earlierPause
    ? res.expiresAt === null
      ? 'Key released. It works again, with no expiry, as before the pause.'
      : res.stillExpired
        ? 'Key released, and its expiry from before the pause was put back. That expiry has already passed, so the key remains expired: the organization must make a new key.'
        : 'Key released. It works again until its own expiry, as before the pause.'
    : res.stillExpired
      ? 'Key released. Its own expiry has already passed, so the key remains expired: the organization must make a new key.'
      : 'Key released. It works again from its next request.';
  const both = !res.bothPauses
    ? ''
    : !res.earlierPauseLeft
      ? ' It also carried a pause made the earlier way (by its expiry); both were released.'
      : res.earlierPauseLeft === 'changed'
        ? ' It also carried a pause made the earlier way (by its expiry), which changed while this ran and was left as it is: the key stays refused. Reload and press Release again.'
        : res.earlierPauseLeft === 'release_unknown'
          ? ' It also carried a pause made the earlier way (by its expiry); no answer came back on undoing that one. Reload to see whether the key still reads as paused before pressing Release again.'
          : ' It also carried a pause made the earlier way (by its expiry), which could not be undone: the key stays refused. Press Release again.';
  const leftMessage =
    res.bothPauses && res.earlierPauseLeft
      ? 'The pause on the key was released.' + both
      : message + both;
  const answer = doneAfter(leftMessage, res, ACTED_NOT_RECORDED, 'change');
  // A pause left on the key is an unfinished step, whatever the records did.
  return ok(res.earlierPauseLeft ? { ...answer, complete: false } : answer);
}

/** T5: revoke one API key, confirmed by the typed prefix. */
export async function revokeOrgApiKeyAction(input: {
  organizationId: string;
  keyId: string;
  confirmPrefix: string;
}): Promise<ActionResult<OrgToolDone>> {
  const res = await revokeOrgApiKey(input);
  if (!res.ok) return refusal(res);
  return ok(
    done(
      'Key revoked. The public API answers "API key revoked." to it from its next request. This cannot be undone: the organization must make a new key for anything that used it.',
      res.recorded,
      ' The key IS revoked, but the record of it could not be written to the platform audit trail. Press nothing again.',
    ),
  );
}

/** T6: require the authenticator for everyone, confirmed by the typed name. */
export async function requireOrgAuthenticatorAction(input: {
  organizationId: string;
  confirmName: string;
}): Promise<ActionResult<OrgToolDone>> {
  const res = await requireOrgAuthenticator(input);
  if (!res.ok) return refusal(res);
  return ok(
    done(
      `The rule is now ${ruleWords('all_required')} (it was ${ruleWords(res.previousPolicy)}). Members without an authenticator are sent to set one up on their next page; nobody was signed out.`,
      res.recorded,
    ),
  );
}

/** T6: put the rule back as it was before the platform raised it. */
export async function restoreOrgAuthenticatorRuleAction(input: {
  organizationId: string;
}): Promise<ActionResult<OrgToolDone>> {
  const res = await restoreOrgAuthenticatorRule(input);
  if (!res.ok) return refusal(res);
  return ok(
    done(
      `The rule is back to ${ruleWords(res.restoredPolicy)}, as it was before the platform raised it.`,
      res.recorded,
      ACTED_NOT_RECORDED,
    ),
  );
}
