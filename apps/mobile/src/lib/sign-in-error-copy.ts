import { CONNECTION_FAILURE_COPY } from './connection-copy';

/**
 * The sentence the password sign-in shows for a refused or failed attempt
 * (docket N15). The auth client reports a request that got no usable answer
 * (the phone offline, or a gateway that timed out: 502, 503, 504 and the
 * Cloudflare 52x codes) as an AuthRetryableFetchError whose message is the
 * gateway's own text, often raw JSON. That is never shown: the one existing
 * connection sentence is (connection-copy.ts). Every other error keeps the
 * server's own sentence, exactly as before.
 *
 * Used by the password step and by the authenticator-code step (verifyMfa,
 * N43): the same sentence on both screens.
 *
 * Words only: the caller still returns an error and signs nobody in.
 * Dependency-free, so tests import it under every mock.
 */
export function signInErrorMessage(error: { message: string; name?: string }): string {
  return error.name === 'AuthRetryableFetchError' ? CONNECTION_FAILURE_COPY : error.message;
}

/**
 * What the authenticator-code screen says when the server judged the code
 * wrong (S151): the sentence the web's code page shows (apps/web
 * mfa-code-attempts.ts MFA_CODE_REFUSED, read by a test), not the provider's
 * raw text. Decided by the error's `code` (mfa_verification_failed, the web's
 * own rule in auth-error-classify.ts classifyMfaCodeError), never by its
 * message; every other answer is worded as the password step words it.
 */
export const MFA_CODE_REFUSED = 'That code is not valid. Check your authenticator app and try again.';

export function codeCheckErrorMessage(error: {
  message: string;
  name?: string;
  code?: unknown;
}): string {
  return error.code === 'mfa_verification_failed' ? MFA_CODE_REFUSED : signInErrorMessage(error);
}
