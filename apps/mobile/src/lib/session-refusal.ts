import type { StoredSessionTokens } from './auth-storage';
import { classifyOwnProfileRead, type OwnProfileAnswer } from './own-profile-read';

/**
 * WHY THE PHONE WAS SIGNED OUT, WHEN THE AUTH SERVER ENDED ITS SESSION
 * (walk F1 step 3, 2026-12-04).
 *
 * A disable revokes the account's sessions. The phone's next word with the
 * auth server is then usually its own: the identity check on every return
 * to the app (auth-context.tsx) or a pull's user read asks GET
 * /auth/v1/user, and a token refresh POSTs /auth/v1/token. The server
 * answers the revoked session with `session_not_found` (or, for a refresh,
 * `refresh_token_not_found`), and auth-js itself removes the session from
 * the phone and tells SIGNED_OUT (auth-js 2.105.1 GoTrueClient.js: _getUser
 * 2477-2512 and _callRefreshToken 3901-3945, through _removeSession
 * 4012-4022; lib/fetch.js 53-57). No code of the app's decides that
 * sign-out, and by the time any of it hears of it the session is gone from
 * the phone, so nothing said why.
 *
 * So the answer is looked at as it arrives, before auth-js acts on it: the
 * Supabase client's fetch (supabase.ts) hands such a refusal to one check,
 * and holds the answer back until the check ends or SESSION_REFUSAL_CHECK_
 * TIMEOUT_MS passes, whichever is first. The session is still on the phone
 * then, and the check is:
 *   - only for the session the refused request was sent for, stored on the
 *     phone now (the same access token, or for a refresh the same refresh
 *     token): a request for any other account or session is not checked;
 *   - ONE read of the account's own profile row (own-profile-read.ts) with
 *     that session's own access token, which the database still accepts
 *     until it expires, without asking the auth server. Not an /api/v1
 *     read: the web API asks the auth server about the token first
 *     (web lib/auth/api-context.ts withApiContext), so for a revoked session
 *     it answers a plain 401 that never names a disabled account;
 *   - once per session, never retried, and never a sign-out of its own:
 *     auth-js signs the phone out, once, as before;
 *   - the sentence (account-disabled-sign-out.ts) only when the row says
 *     the account is disabled, the same session is still stored after the
 *     read, and the time allowed has not run out. A refused, failed or late
 *     read, or a live account (a password change, "signed out everywhere"),
 *     says nothing, as before.
 *
 * Imports only own-profile-read.ts, a leaf, and a type.
 */

/** How long the answer is held back for the check: past it, auth-js signs out as before. */
export const SESSION_REFUSAL_CHECK_TIMEOUT_MS = 5_000;

/** A request the auth server refused because the session it was sent for no longer exists. */
export type SessionRefusal =
  /** GET /auth/v1/user: the access token it was sent with. */
  | { via: 'user'; accessToken: string }
  /** POST /auth/v1/token?grant_type=refresh_token: the refresh token it sent. */
  | { via: 'refresh'; refreshToken: string };

/** What is done with a refusal before auth-js acts on it; `signal` aborts when the time is up. */
export type SessionRefusalCheck = (refusal: SessionRefusal, signal: AbortSignal) => Promise<void>;

/** The error codes that end the session (auth-js lib/fetch.js handleError reads `code`, else `error_code`). */
const USER_READ_ENDED = new Set(['session_not_found']);
const REFRESH_ENDED = new Set(['session_not_found', 'refresh_token_not_found']);

function urlOf(input: RequestInfo | URL): URL | null {
  try {
    if (typeof input === 'string') return new URL(input);
    if (input instanceof URL) return input;
    return new URL((input as Request).url);
  } catch {
    return null;
  }
}

function methodOf(input: RequestInfo | URL, init: RequestInit | undefined): string {
  const m =
    init?.method ??
    (typeof input === 'object' && input !== null && 'method' in input ? input.method : 'GET');
  return m.toUpperCase();
}

function headerOf(init: RequestInit | undefined, name: string): string | null {
  const h = init?.headers;
  if (!h) return null;
  if (typeof Headers !== 'undefined' && h instanceof Headers) return h.get(name);
  const entries = Array.isArray(h) ? h : Object.entries(h as Record<string, string>);
  const found = entries.find(([k]) => k.toLowerCase() === name.toLowerCase());
  return found ? String(found[1]) : null;
}

/** Which kind of auth request this is, or null for every other request. */
function authRequestKind(
  authUrl: string,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): 'user' | 'refresh' | null {
  const url = urlOf(input);
  if (!url) return null;
  const path = `${url.origin}${url.pathname}`;
  const method = methodOf(input, init);
  if (path === `${authUrl}/user` && method === 'GET') return 'user';
  if (
    path === `${authUrl}/token` &&
    method === 'POST' &&
    url.searchParams.get('grant_type') === 'refresh_token'
  ) {
    return 'refresh';
  }
  return null;
}

/** The auth server's error body, as far as it is read here. */
interface AuthErrorBody {
  code?: unknown;
  error_code?: unknown;
}

/**
 * The refusal this answer is, or null. Read from a copy of the answer, so
 * auth-js still reads the original.
 */
export async function readSessionRefusal(
  authUrl: string,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  res: Response,
): Promise<SessionRefusal | null> {
  const kind = authRequestKind(authUrl, input, init);
  if (!kind || res.ok || res.status < 400 || res.status >= 500) return null;
  let body: AuthErrorBody | null;
  try {
    body = (await res.clone().json()) as AuthErrorBody | null;
  } catch {
    return null;
  }
  const code =
    typeof body?.code === 'string'
      ? body.code
      : typeof body?.error_code === 'string'
        ? body.error_code
        : null;
  if (!code) return null;
  if (kind === 'user') {
    if (!USER_READ_ENDED.has(code)) return null;
    const auth = headerOf(init, 'Authorization');
    const token = auth?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    return token ? { via: 'user', accessToken: token } : null;
  }
  if (!REFRESH_ENDED.has(code)) return null;
  let refreshToken: unknown;
  try {
    refreshToken = (JSON.parse(String(init?.body ?? '')) as { refresh_token?: unknown }).refresh_token;
  } catch {
    return null;
  }
  return typeof refreshToken === 'string' && refreshToken ? { via: 'refresh', refreshToken } : null;
}

/**
 * The Supabase client's fetch: `base`, with a refusal of the session (an
 * auth request only) handed to `check()` before the answer goes back to
 * auth-js, for at most `timeoutMs`. Every other answer goes back untouched,
 * and nothing here throws: a check that fails or runs out of time leaves
 * the answer as it was.
 */
export function createSessionRefusalFetch(
  base: typeof fetch,
  opts: { authUrl: string; check: () => SessionRefusalCheck | null; timeoutMs: number },
): typeof fetch {
  const authUrl = opts.authUrl.replace(/\/+$/, '');
  return (input, init) => {
    const sent = base(input, init);
    if (!opts.check() || !authRequestKind(authUrl, input, init)) return sent;
    return sent.then(async (res) => {
      const check = opts.check();
      if (!check || res.ok) return res;
      const ctrl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeUp = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          ctrl.abort();
          resolve();
        }, opts.timeoutMs);
      });
      const inspect = (async () => {
        const refusal = await readSessionRefusal(authUrl, input, init, res);
        if (refusal && !ctrl.signal.aborted) await check(refusal, ctrl.signal);
      })().catch(() => undefined);
      try {
        await Promise.race([inspect, timeUp]);
      } finally {
        clearTimeout(timer);
        // Ended either way: a check still running may no longer say anything.
        ctrl.abort();
      }
      return res;
    });
  };
}

/**
 * The check: one read of the account's own profile row, for the session the
 * refused request was sent for, and `note()` (the sentence) only when it
 * says the account is disabled. See the head of this file.
 */
export function createDisabledAtRefusalCheck(deps: {
  /** The session stored on the phone now, or null (none, or not readable). */
  storedSession: () => Promise<StoredSessionTokens | null>;
  /** The account's own profile row, read with `accessToken` and no other. */
  readOwnProfile: (userId: string, accessToken: string, signal: AbortSignal) => Promise<OwnProfileAnswer | null>;
  /** Keep the sentence for the sign-in screen. */
  note: () => void;
}): SessionRefusalCheck {
  // The access token of the session last checked: one check per session.
  let lastChecked: string | null = null;
  const stored = () => deps.storedSession().catch(() => null);
  return async (refusal, signal) => {
    const session = await stored();
    if (!session || signal.aborted) return;
    const same =
      refusal.via === 'user'
        ? session.accessToken === refusal.accessToken
        : session.refreshToken === refusal.refreshToken;
    if (!same || lastChecked === session.accessToken) return;
    lastChecked = session.accessToken;
    const answer = await deps
      .readOwnProfile(session.userId, session.accessToken, signal)
      .catch(() => null);
    if (classifyOwnProfileRead(answer, session.userId) !== 'disabled') return;
    // Still in time, and still the same session on the phone: auth-js has
    // not acted yet, and nobody signed in meanwhile.
    const after = await stored();
    if (signal.aborted || !after) return;
    if (after.userId !== session.userId || after.accessToken !== session.accessToken) return;
    deps.note();
  };
}
