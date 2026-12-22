import { ServiceError } from '../context';

/**
 * The sentence mfaGateError answers for an enrolled member (context.ts); a
 * test holds the two together.
 */
export const AAL2_REFUSAL_COPY = 'Re-authenticate with MFA before performing this action.';

/**
 * The database's own "enter your authenticator code" refusal, as the
 * ServiceError the apps' code-needed refusal reads.
 *
 * Some database functions refuse a call of a session whose account has a
 * verified authenticator factor and has not entered its code: SQLSTATE 42501
 * with the hint `aal2_required`. The apps act on exactly that pair. This is
 * the one place that recognises it at a database call's error branch and
 * answers what every other step-up refusal answers (mfaGateError for an
 * enrolled member: 403 forbidden, `details.reason: 'aal2_required'`, the same
 * sentence), so the
 * phone's API answer carries the reason it already acts on and the web shows
 * the existing sentence.
 *
 * Call it first in an RPC's error branch, before any arm that reads a 42501
 * by its message. It returns null for every other error, including a 42501
 * with no hint or with another hint, which each call site then maps exactly
 * as before.
 */
export function aal2DatabaseRefusal(
  error: { code?: string | null; hint?: string | null } | null | undefined,
): ServiceError | null {
  if (!error || error.code !== '42501') return null;
  if ((error.hint ?? '').trim() !== 'aal2_required') return null;
  return new ServiceError('forbidden', AAL2_REFUSAL_COPY, { reason: 'aal2_required' });
}
