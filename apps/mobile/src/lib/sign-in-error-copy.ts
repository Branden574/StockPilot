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
