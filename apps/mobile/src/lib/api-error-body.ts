/**
 * Reading a refused request's body, and the sentence for a status, shared by
 * api() and the AI chat (lib/ai-chat.ts), which posts with fetch itself to
 * read the route's stream. One copy, so the two never read a refusal two ways
 * (recurring pattern 26). api-errors.test.ts runs both.
 *
 * Dependency-free on purpose: no React Native or Expo import, so it loads
 * under vitest, and under the tests that mock ./api.
 */

export interface ErrorBody {
  /** The body's `message`, when it is text. Shown to a person. */
  message: string | null;
  /**
   * The body's `error`, when it is text: a machine code on most routes, so
   * never a sentence for a person (ApiError.code says why).
   */
  code: string | undefined;
  /** The body's `details`, uninspected: its shape is the caller's business. */
  details: unknown;
  /**
   * The body's top-level `reason`, when it is text. On a 401 the web API
   * sets it to 'account_disabled' only for a bearer token the auth server
   * verified whose account is disabled (web server/lib/api-signed-out.ts);
   * api() hands it to the 401 bus (account-eviction.ts notifyUnauthorized).
   * A machine word, never shown to a person.
   */
  reason: string | undefined;
}

/**
 * The parts of our JSON error shape, `{ error, message, details }`.
 *
 * NEVER the raw body. Anything that does not reach a route handler (a 404
 * from the framework, an edge or bot challenge, a proxy error page) answers
 * with an HTML document, which was put on screen where a sentence belonged
 * (the staging screen, simulator 2026-07-22). A body is read only when it
 * parses as our JSON; anything else reads as nothing.
 */
export function readErrorBody(raw: string): ErrorBody {
  let message: string | null = null;
  let code: string | undefined;
  let details: unknown;
  let reason: string | undefined;
  if (raw.trimStart().startsWith('{')) {
    try {
      const body = JSON.parse(raw) as {
        message?: unknown;
        error?: unknown;
        details?: unknown;
        reason?: unknown;
      };
      message = typeof body.message === 'string' ? body.message : null;
      code = typeof body.error === 'string' ? body.error : undefined;
      details = body.details;
      reason = typeof body.reason === 'string' ? body.reason : undefined;
    } catch {
      message = null;
    }
  }
  return { message, code, details, reason };
}

/**
 * A 401, in words that claim no cause: the API answers 401 for no session or
 * an ended one, a code not entered, no membership in the workspace asked for,
 * and a disabled account. The account probe api() asks for decides whether
 * the app signs out. The same words as core's ACCOUNT_DELETE_SIGN_IN_AGAIN_COPY.
 */
export const SIGN_IN_AGAIN_COPY = 'Sign in again to continue.';

/** What to say when the body said nothing a person can act on. */
export function statusSentence(status: number): string {
  return status === 401 || status === 403
    ? 'You do not have access to that.'
    : status === 404
      ? 'That is not available on this version of the app. Update the app and try again.'
      : status >= 500
        ? 'The server had a problem. Try again in a moment.'
        : status === 429
          ? 'Too many tries. Wait a moment and try again.'
          : `Request failed (${status}).`;
}
