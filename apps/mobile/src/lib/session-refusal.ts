import type { StoredSessionTokens } from './auth-storage';
import { decodeJwtPayload } from './mfa-level';
import { classifyOwnProfileRead, type OwnProfileAnswer } from './own-profile-read';

/**
 * WHY THE PHONE WAS SIGNED OUT, WHEN THE AUTH SERVER ENDED ITS SESSION
 * (walk F1 step 3, 2026-12-04; security review of 4650ad2de).
 *
 * A disable revokes the account's sessions. The phone's next word with the
 * auth server is then usually its own: the identity check on every return
 * to the app (auth-context.tsx) or a pull's user read asks GET
 * /auth/v1/user, and a token refresh POSTs /auth/v1/token. The server
 * refuses the revoked session, and auth-js itself removes the session from
 * the phone and tells SIGNED_OUT (auth-js 2.105.1 GoTrueClient.js: _getUser
 * 2477-2512 and _callRefreshToken 3901-3945, through _removeSession
 * 4012-4022). No code of the app's decides that sign-out, and by the time
 * any of it hears of it the session is gone from the phone, so nothing said
 * why.
 *
 * So the answer is looked at as it arrives, before auth-js acts on it:
 *   - The two auth requests only (the user read, the refresh), and only an
 *     answer auth-js will sign out on, read exactly as auth-js reads it
 *     (lib/fetch.js handleError: no 502-530 gateway answer, the body's
 *     `code` only when X-Supabase-Api-Version is 2024-01-01 or later,
 *     otherwise `error_code`): the user read on `session_not_found` (the
 *     only code _getUser removes the session on), the refresh on
 *     `session_not_found`, `refresh_token_not_found` or `user_banned` (a
 *     few of the codes _callRefreshToken removes it on).
 *   - The body is read ONCE, here, and auth-js is handed a new answer made
 *     of the same status, headers and text: expo/fetch's clone() tees the
 *     native stream, and this way nothing auth-js reads depends on it.
 *   - The answer is held back until one check ends or SESSION_REFUSAL_CHECK_
 *     TIMEOUT_MS passes, whichever is first. The session is still on the
 *     phone then, and the check is: only for the session the refused request
 *     was sent for, stored on the phone now; ONE read of the account's own
 *     profile row with that session's own access token, which the database
 *     still accepts until it expires (not /api/v1: the web API asks the auth
 *     server first and answers a plain 401); once per session (by its id,
 *     the JWT's session_id: no token is kept), never retried, never a
 *     sign-out of its own.
 *   - When the row says the account is disabled, the sentence is only
 *     PENDING (createRefusalNotice): it becomes the sign-in screen's sentence
 *     when the SIGNED_OUT that follows the released answer comes and the
 *     stored session is confirmed gone. It is dropped when the session is
 *     still stored then, on SIGNED_IN or any event that carries a session,
 *     REFUSAL_NOTICE_PENDING_MS after the release with no SIGNED_OUT, and by
 *     a deliberate sign-out (which also refuses a new one while it runs).
 *
 * A refused, failed or late read, or a live account (a password change,
 * "signed out everywhere"), says nothing, as before.
 *
 * Imports two leaves (mfa-level.ts, own-profile-read.ts) and a type.
 */

/** How long the answer is held back for the check: past it, auth-js signs out as before. */
export const SESSION_REFUSAL_CHECK_TIMEOUT_MS = 5_000;

/** How long after the held answer goes back a pending sentence waits for auth-js's SIGNED_OUT. */
export const REFUSAL_NOTICE_PENDING_MS = 2_000;

/** A request the auth server refused in a way auth-js signs the phone out on. */
export type SessionRefusal =
  /** GET /auth/v1/user: the access token it was sent with. */
  | { via: 'user'; accessToken: string }
  /** POST /auth/v1/token?grant_type=refresh_token: the refresh token it sent. */
  | { via: 'refresh'; refreshToken: string };

/** What is done with a refusal before auth-js acts on it; `signal` aborts when the answer goes back. */
export type SessionRefusalCheck = (refusal: SessionRefusal, signal: AbortSignal) => Promise<void>;

// auth-js 2.105.1, copied: lib/fetch.js NETWORK_ERROR_CODES, lib/constants.js
// API_VERSION_HEADER_NAME and API_VERSIONS, lib/helpers.js API_VERSION_REGEX.
const NETWORK_ERROR_CODES = [502, 503, 504, 520, 521, 522, 523, 524, 530];
const API_VERSION_HEADER_NAME = 'X-Supabase-Api-Version';
const API_VERSION_REGEX = /^2[0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|1[0-9]|2[0-9]|3[0-1])$/i;
const API_VERSION_2024_01_01 = Date.parse('2024-01-01T00:00:00.0Z');

/** The codes auth-js signs out on, per request (see the head of this file). */
const USER_READ_ENDED = new Set(['session_not_found']);
const REFRESH_ENDED = new Set(['session_not_found', 'refresh_token_not_found', 'user_banned']);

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

/** A refused answer, as read once here. */
export interface RefusedAnswer {
  status: number;
  headers: Headers;
  text: string;
}

/**
 * The error code auth-js takes from this answer, or null: lib/fetch.js
 * handleError, line for line (helpers.js parseResponseAPIVersion for the
 * header).
 */
function authErrorCode(answer: RefusedAnswer): string | null {
  if (answer.status >= 200 && answer.status < 300) return null;
  if (NETWORK_ERROR_CODES.includes(answer.status)) return null;
  let data: unknown;
  try {
    data = JSON.parse(answer.text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const body = data as { code?: unknown; error_code?: unknown };
  const version = answer.headers.get(API_VERSION_HEADER_NAME);
  const versioned =
    version !== null &&
    API_VERSION_REGEX.test(version) &&
    new Date(`${version}T00:00:00.0Z`).getTime() >= API_VERSION_2024_01_01;
  if (versioned && typeof body.code === 'string') return body.code;
  if (typeof body.error_code === 'string') return body.error_code;
  return null;
}

/** The refusal this answer is (one auth-js signs out on), or null. */
export function readSessionRefusal(
  authUrl: string,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  answer: RefusedAnswer,
): SessionRefusal | null {
  const kind = authRequestKind(authUrl, input, init);
  if (!kind) return null;
  const code = authErrorCode(answer);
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
 * The answer auth-js gets after the body was read here: the same status,
 * status text, headers and text. A body that could not be read gets an empty
 * one, so auth-js's own read fails as it would have (AuthUnknownError).
 */
function answerFor(res: Response, text: string): Response {
  const headers = new Headers();
  res.headers.forEach((value, name) => headers.append(name, value));
  return new Response(text, { status: res.status, statusText: res.statusText, headers });
}

/**
 * The Supabase client's fetch: `base`, with an auth request's refusal of the
 * session handed to `check()` before the answer goes back to auth-js, for at
 * most `timeoutMs`. Every other answer goes back untouched (an auth request's
 * other 400-599 answers as a copy, the same status, headers and text), and
 * nothing here throws: a check that fails or runs out of time leaves the
 * answer as it was.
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
      // auth-js reads no body from a gateway answer (lib/fetch.js), and an
      // answer outside 400-599 is not one it signs out on here: both as they came.
      if (!check || res.status < 400 || res.status > 599) return res;
      if (NETWORK_ERROR_CODES.includes(res.status)) return res;
      let text: string;
      try {
        text = await res.text();
      } catch {
        return answerFor(res, '');
      }
      const copy = answerFor(res, text);
      const refusal = readSessionRefusal(authUrl, input, init, {
        status: res.status,
        headers: copy.headers,
        text,
      });
      if (!refusal) return copy;
      const ctrl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeUp = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, opts.timeoutMs);
      });
      const inspect = check(refusal, ctrl.signal).catch(() => undefined);
      try {
        await Promise.race([inspect, timeUp]);
      } finally {
        clearTimeout(timer);
        // The answer goes back now: a check still running may no longer say
        // anything, and a pending sentence waits for auth-js's SIGNED_OUT.
        ctrl.abort();
      }
      return copy;
    });
  };
}

/** The session a token belongs to (the JWT's session_id claim), or null. */
function sessionIdOf(accessToken: string): string | null {
  const id = decodeJwtPayload(accessToken)?.session_id;
  return typeof id === 'string' && id ? id : null;
}

/** The sentence a check found, before auth-js has signed the session out. */
export interface RefusalNotice {
  /** Where pending sentences stand: a check reads it first and hands it to hold(). */
  epoch(): number;
  /**
   * The row says disabled: the sentence is pending for this session until
   * the SIGNED_OUT after `released` aborts (the answer going back to
   * auth-js). Refused when anything dropped pending sentences since `epoch`.
   */
  hold(session: { userId: string; sessionId: string }, epoch: number, released: AbortSignal): void;
  /** Every auth event (the AuthProvider's onAuthStateChange). */
  onAuthEvent(event: string, hasSession: boolean): void;
  /** A deliberate sign-out: a pending sentence goes, and none is held until the returned end is called. */
  suppress(): () => void;
}

export function createRefusalNotice(deps: {
  /** The session stored on the phone now, or null (none); rejects when unreadable. */
  storedSession: () => Promise<StoredSessionTokens | null>;
  /** Keep the sentence for the sign-in screen. */
  note: () => void;
  /**
   * The sentence is on its way (true: the SIGNED_OUT came, the read that
   * confirms the session is gone has not answered) or no longer is (false).
   * Where the phone lands is chosen on that SIGNED_OUT, before the read
   * answers (sign-in-notice.ts expectSignInNotice).
   */
  expect?: (on: boolean) => void;
  pendingMs: number;
}): RefusalNotice {
  interface Pending {
    /** Whose sentence it is: the account and the session the check read for. */
    userId: string;
    sessionId: string;
    released: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  }
  let epoch = 0;
  let suppressed = 0;
  let pending: Pending | null = null;

  const drop = () => {
    if (pending?.timer) clearTimeout(pending.timer);
    pending = null;
    epoch += 1;
    deps.expect?.(false);
  };

  return {
    epoch: () => epoch,

    hold(session, at, released) {
      if (suppressed > 0 || at !== epoch || released.aborted) return;
      if (pending?.timer) clearTimeout(pending.timer);
      const p: Pending = { ...session, released: false, timer: null };
      pending = p;
      released.addEventListener('abort', () => {
        if (pending !== p) return;
        p.released = true;
        p.timer = setTimeout(() => {
          if (pending === p) drop();
        }, deps.pendingMs);
      });
    },

    onAuthEvent(event, hasSession) {
      if (event === 'SIGNED_OUT') {
        const p = pending;
        // Only the SIGNED_OUT that follows the answer going back to auth-js.
        if (!p?.released) return;
        // Owed from this SIGNED_OUT on: the root gate chooses where the phone
        // lands now, and the read below answers later.
        deps.expect?.(true);
        void deps.storedSession().then(
          (now) => {
            // Dropped meanwhile (SIGNED_IN, a deliberate sign-out, the time):
            // the drop has already said it is no longer on its way.
            if (pending !== p) return;
            drop();
            // Confirmed gone: auth-js signed this session out.
            if (now === null) deps.note();
          },
          () => {
            if (pending === p) drop();
          },
        );
        return;
      }
      // A session is still (or again) here: auth-js did not sign out. A check
      // still running for the session before it holds nothing either.
      if (event === 'SIGNED_IN' || hasSession) drop();
    },

    suppress() {
      drop();
      suppressed += 1;
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        suppressed -= 1;
      };
    },
  };
}

/**
 * The check: one read of the account's own profile row, for the session the
 * refused request was sent for, and the sentence held pending (`notice`)
 * only when it says the account is disabled. See the head of this file.
 */
export function createDisabledAtRefusalCheck(deps: {
  /** The session stored on the phone now, or null (none); rejects when unreadable. */
  storedSession: () => Promise<StoredSessionTokens | null>;
  /** The account's own profile row, read with `accessToken` and no other. */
  readOwnProfile: (userId: string, accessToken: string, signal: AbortSignal) => Promise<OwnProfileAnswer | null>;
  notice: RefusalNotice;
}): SessionRefusalCheck {
  // The id of the session last checked: one check per session, and no token kept.
  let lastChecked: string | null = null;
  const stored = () => deps.storedSession().catch(() => null);
  return async (refusal, signal) => {
    const epoch = deps.notice.epoch();
    const session = await stored();
    if (!session || signal.aborted) return;
    const same =
      refusal.via === 'user'
        ? session.accessToken === refusal.accessToken
        : session.refreshToken === refusal.refreshToken;
    if (!same) return;
    const sessionId = sessionIdOf(session.accessToken);
    if (!sessionId || lastChecked === sessionId) return;
    lastChecked = sessionId;
    const answer = await deps
      .readOwnProfile(session.userId, session.accessToken, signal)
      .catch(() => null);
    if (classifyOwnProfileRead(answer, session.userId) !== 'disabled') return;
    // Still in time, and still the same session on the phone: auth-js has
    // not acted yet, and nobody signed in meanwhile.
    const after = await stored();
    if (signal.aborted || !after) return;
    if (after.userId !== session.userId || after.accessToken !== session.accessToken) return;
    deps.notice.hold({ userId: session.userId, sessionId }, epoch, signal);
  };
}
