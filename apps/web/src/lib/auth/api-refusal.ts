/**
 * WHY withApiContext ANSWERED null, for the three answers a route's own 401
 * must not hide (server/lib/api-signed-out.ts reads them).
 *
 *   - `account_disabled`: the auth server verified the token (or the cookie
 *     session) and the account it names is disabled. The route answers its own
 *     401 body plus `reason: 'account_disabled'`, so a phone holding that
 *     account's valid token can sign out at once instead of retrying a request
 *     the API will refuse for as long as the account stays disabled. Nobody
 *     else ever gets the field: a missing, malformed, expired or refused token
 *     never reaches the status read, and only the holder of the account's own
 *     valid token is told.
 *   - `auth_unavailable`: the auth server could not be asked whether the token
 *     is good (the request did not reach it, it failed with a 5xx, it was
 *     rate-limited, or it timed out). The route answers a retryable 503 instead
 *     of its 401: a 401 tells a phone its session is no longer accepted, which
 *     is not what happened, and a short outage of the auth server would make
 *     every active phone act on it at once. The same mark for a route that
 *     answers before the authenticator code (allowStepUpPending) when a
 *     session that owes the code got no answer from get_request_context: the
 *     request context could not be built, and no separate reads are made.
 *   - `organization_changed`: the call came from a dashboard page drawn for
 *     another organization than the one it resolved to
 *     (lib/page-organization/header.ts). The route answers one 409 with the
 *     fixed sentence instead of its 401: the caller is signed in, and a 401
 *     would say otherwise. Only a call that names a page organization can get
 *     it, so the phone never does.
 *
 * Everything else that returns null (no token, a token the auth server
 * refused, a session that owes its authenticator code, a cross-site cookie
 * write, no membership in the requested organization) leaves no mark, and the
 * route answers exactly the 401 it always has.
 *
 * Kept per request object (a WeakMap: nothing outlives the request), set only
 * by withApiContext, which forgets the request's previous mark each time it
 * starts. In memory only; it imports nothing.
 */

export type ApiRefusalCause = 'account_disabled' | 'auth_unavailable' | 'organization_changed';

const causes = new WeakMap<Request, ApiRefusalCause>();

/** Records why withApiContext answered null for this request. */
export function noteApiRefusal(req: Request | undefined, cause: ApiRefusalCause): void {
  if (req) causes.set(req, cause);
}

/** Forgets the request's mark: withApiContext calls it before it judges the request again. */
export function forgetApiRefusal(req: Request | undefined): void {
  if (req) causes.delete(req);
}

/** Why withApiContext answered null for this request, or null when it left no mark. */
export function apiRefusalOf(req: Request | undefined): ApiRefusalCause | null {
  return req ? (causes.get(req) ?? null) : null;
}

/**
 * Whether the auth server's answer to "who is this?" was no verdict at all,
 * from the error auth-js returned beside a null user:
 *   - AuthRetryableFetchError: the request never got an answer (a network
 *     failure, a timeout, a reset connection: status 0) or the answer was a
 *     5xx auth-js lists as retryable (500-504, 520-530);
 *   - AuthApiError with a 5xx outside that list, or a 429 (the auth server or
 *     its gateway would not answer now; that is no word on the token).
 * Every other error is a verdict (a bad, expired or revoked token, a session
 * that no longer exists, an answer that was not the auth server's JSON), and
 * so is no error at all.
 *
 * Read by the error's name and status, not by class: the error comes from
 * auth-js on this server, never from the caller.
 */
export function authCheckDidNotAnswer(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { name?: unknown; status?: unknown };
  if (e.name === 'AuthRetryableFetchError') return true;
  if (e.name === 'AuthApiError' && typeof e.status === 'number') {
    return e.status >= 500 || e.status === 429;
  }
  return false;
}

/** Three base64url parts: the only shape a Supabase access token has. */
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Longer than any access token the auth server issues. */
const MAX_TOKEN_LENGTH = 16_384;

/**
 * Whether a bearer token could still be accepted if the auth server answered:
 * it has a token's shape and its own `exp` claim is still ahead. Read WITHOUT
 * verifying the signature, and used only to choose between two refusals: a
 * malformed or expired token keeps the 401 it has always had even while the
 * auth server cannot be asked, and only a token that may be good gets the
 * retryable 503.
 */
export function tokenMayStillBeCurrent(token: string, nowMs: number): boolean {
  if (token.length > MAX_TOKEN_LENGTH || !JWT_SHAPE.test(token)) return false;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as {
      exp?: unknown;
    } | null;
    const exp = payload?.exp;
    return typeof exp === 'number' && Number.isFinite(exp) && exp * 1000 > nowMs;
  } catch {
    return false;
  }
}
