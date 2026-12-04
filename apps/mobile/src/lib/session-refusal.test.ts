import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { ACCOUNT_DISABLED_MESSAGE } from '@stockpilot/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  beginDeliberateSignOut,
  checkDisabledAtSessionRefusal,
  settleRefusalNotice,
} from './account-disabled-sign-out';
import { authStorageKeyFor, type StoredSessionTokens } from './auth-storage';
import {
  createDisabledAtRefusalCheck,
  createRefusalNotice,
  createSessionRefusalFetch,
  readSessionRefusal,
  REFUSAL_NOTICE_PENDING_MS,
  SESSION_REFUSAL_CHECK_TIMEOUT_MS,
  type SessionRefusal,
  type SessionRefusalCheck,
} from './session-refusal';
import { noteSignInNotice, signInNotice } from './sign-in-notice';
import { setSessionRefusalCheck, supabase } from './supabase';

/**
 * WALK F1 STEP 3, RUN, and the security review of 4650ad2de: a disable
 * revokes the account's sessions, and the phone's next word with the auth
 * server (its identity check on a return to the app, a pull's user read, a
 * token refresh) is refused. auth-js signs the phone out itself on that
 * answer. Before it does, the phone checks the account's own profile row
 * once (session-refusal.ts), and the sign-in screen says the account is
 * disabled only when the row says so AND auth-js then signs that session
 * out.
 *
 * Run on the real client supabase.ts creates (real auth-js 2.105.1, the
 * real fetch wrapper), the real check and pending sentence
 * (account-disabled-sign-out.ts, with the listener the AuthProvider adds)
 * and the real sentence store; only the Keychain and the network are faked.
 *
 * Made-up data only (the repository is public).
 */

const project = vi.hoisted(() => {
  const address = 'https://project-ref.example.test';
  const publicValue = 'public-value-for-tests';
  process.env.EXPO_PUBLIC_SUPABASE_URL = address;
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = publicValue;
  return { address, publicValue };
});

const keychain = vi.hoisted(() => new Map<string, string>());

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async (k: string) => keychain.get(k) ?? null),
  setItemAsync: vi.fn(async (k: string, v: string) => {
    keychain.set(k, v);
  }),
  deleteItemAsync: vi.fn(async (k: string) => {
    keychain.delete(k);
  }),
}));
vi.mock('react-native-url-polyfill/auto', () => ({}));
// vi.hoisted and vi.mock run before the imports above: supabase.ts reads the
// project from the environment, and its client the faked Keychain.

const KEY = authStorageKeyFor(project.address);
const U1 = '0d000000-0000-0000-0000-0000000000a1';
const U2 = '0d000000-0000-0000-0000-0000000000b2';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims: Record<string, unknown>, tail: string) => `${b64({ alg: 'HS256' })}.${b64(claims)}.${tail}`;
let serial = 0;
/** A made-up session for `userId`, its access token living `lifeS` more seconds. */
function session(userId: string, lifeS = 3600) {
  serial += 1;
  const exp = Math.floor(Date.now() / 1000) + lifeS;
  return {
    access_token: jwt({ sub: userId, session_id: `s-${serial}`, exp }, `made-up-${serial}`),
    refresh_token: `refresh-made-up-${serial}`,
    token_type: 'bearer',
    expires_in: lifeS,
    expires_at: exp,
    user: { id: userId, email: `member-${serial}@example.test`, aud: 'authenticated' },
  };
}
type Session = ReturnType<typeof session>;

function store(s: Session) {
  keychain.set(KEY, JSON.stringify(s));
}
const stored = () => keychain.get(KEY) ?? null;

/** An answer; `version` is its X-Supabase-Api-Version header, none when null. */
const json = (status: number, body: unknown, version: string | null = '2024-01-01') =>
  new Response(JSON.stringify(body), {
    status,
    statusText: 'Made-up status text',
    headers: {
      'content-type': 'application/json',
      ...(version === null ? {} : { 'x-supabase-api-version': version }),
    },
  });

const GONE_MESSAGE = 'Session from session_id claim in JWT does not exist';
const SESSION_GONE = () => json(403, { code: 'session_not_found', message: GONE_MESSAGE });
const REFRESH_GONE = () => json(400, { code: 'refresh_token_not_found', message: 'Invalid Refresh Token: Refresh Token Not Found' });

interface Sent {
  url: string;
  method: string;
  authorization: string | null;
  apikey: string | null;
  redirect: string | null;
}

/** The network: the auth server and the database, as each test sets them. */
const net = {
  sent: [] as Sent[],
  user: SESSION_GONE as () => Response,
  refresh: REFRESH_GONE as () => Response,
  profile: (() => json(200, [])) as (signal: AbortSignal | undefined) => Promise<Response> | Response,
};

const profileRow = (userId: string, disabledAt: string | null) => () =>
  json(200, [{ id: userId, disabled_at: disabledAt }]);
const DISABLED_ROW = profileRow(U1, '2026-12-04T10:40:00Z');

/** Lets every promise already due settle (the Keychain read the SIGNED_OUT starts). */
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

beforeAll(async () => {
  await supabase.auth.initialize();
  await supabase.auth.stopAutoRefresh();
});

const events: string[] = [];
/** The sentence as each event arrived: it is never kept before the SIGNED_OUT. */
const sentenceAtEvent: (string | null)[] = [];
let unsubscribe: (() => void) | null = null;

beforeEach(() => {
  keychain.clear();
  beginDeliberateSignOut()();
  net.sent = [];
  net.user = SESSION_GONE;
  net.refresh = REFRESH_GONE;
  net.profile = () => json(200, []);
  events.length = 0;
  sentenceAtEvent.length = 0;
  // What the AuthProvider registers and listens with (auth-context.tsx).
  setSessionRefusalCheck(checkDisabledAtSessionRefusal);
  const { data } = supabase.auth.onAuthStateChange((event, s) => {
    settleRefusalNotice(event, Boolean(s?.user));
    if (event === 'INITIAL_SESSION') return;
    events.push(event);
    sentenceAtEvent.push(signInNotice());
  });
  unsubscribe = () => data.subscription.unsubscribe();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const method = init?.method ?? 'GET';
      net.sent.push({
        url,
        method,
        authorization: headers.get('authorization'),
        apikey: headers.get('apikey'),
        redirect: init?.redirect ?? null,
      });
      if (url === `${project.address}/auth/v1/user`) return net.user();
      if (url.startsWith(`${project.address}/auth/v1/token?grant_type=refresh_token`)) return net.refresh();
      if (url.startsWith(`${project.address}/rest/v1/user_profiles?`)) return net.profile(init?.signal ?? undefined);
      return json(404, { message: 'not in this test' });
    }),
  );
});

afterEach(() => {
  unsubscribe?.();
  setSessionRefusalCheck(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  // Nothing pending or said carries over to the next test.
  beginDeliberateSignOut()();
});

const profileReads = () => net.sent.filter((s) => s.url.includes('/rest/v1/user_profiles'));
const signOuts = () => events.filter((e) => e === 'SIGNED_OUT').length;
const logoutCalls = () => net.sent.filter((s) => s.url.includes('/auth/v1/logout'));

describe("the auth server refuses the phone's session: the user read (return to the app, a pull)", () => {
  it('the account is disabled: the sentence waits for the SIGNED_OUT auth-js sends, then is kept; signed out once', async () => {
    const s = session(U1);
    store(s);
    let storedAtRead: string | null = 'not read';
    net.profile = () => {
      storedAtRead = stored();
      return DISABLED_ROW();
    };
    const { data, error } = await supabase.auth.getUser();

    expect(data.user).toBeNull();
    expect(error?.name).toBe('AuthSessionMissingError');
    // One read of the account's own row, with the refused session's own
    // token, while that session was still on the phone, redirects refused.
    expect(profileReads()).toHaveLength(1);
    expect(profileReads()[0]).toEqual({
      url: `${project.address}/rest/v1/user_profiles?select=id,disabled_at&id=eq.${U1}`,
      method: 'GET',
      authorization: `Bearer ${s.access_token}`,
      apikey: project.publicValue,
      redirect: 'error',
    });
    expect(storedAtRead).toBe(JSON.stringify(s));
    // auth-js signed out, once; the check itself signed nobody out. Not a
    // word before that SIGNED_OUT, and the sentence once it came.
    expect(events).toEqual(['SIGNED_OUT']);
    expect(sentenceAtEvent).toEqual([null]);
    expect(stored()).toBeNull();
    expect(logoutCalls()).toEqual([]);
    await flush();
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
  });

  // The review's reproduction (probe.test.ts): auth-js reads `code` only from
  // an answer that says it speaks the 2024-01-01 API, so this 403 is a plain
  // AuthApiError to it, and it keeps the session.
  it('session_not_found WITHOUT the version header: auth-js keeps the session, so nothing is held, read or said', async () => {
    const s = session(U1);
    store(s);
    net.user = () => json(403, { code: 'session_not_found', message: GONE_MESSAGE }, null);
    net.profile = DISABLED_ROW;
    const { error } = await supabase.auth.getUser();
    await flush();

    expect(error?.name).toBe('AuthApiError');
    expect(stored()).toBe(JSON.stringify(s));
    expect(signOuts()).toBe(0);
    expect(profileReads()).toEqual([]);
    expect(signInNotice()).toBeNull();
  });

  it.each([
    ['a version before 2024-01-01', '2023-12-31'],
    ['a version that is not a date', '2024-13-01'],
    ['a header that is not a version', 'latest'],
  ])('session_not_found with %s: the same, nothing held, read or said', async (_label, version) => {
    const s = session(U1);
    store(s);
    net.user = () => json(403, { code: 'session_not_found', message: GONE_MESSAGE }, version);
    net.profile = DISABLED_ROW;
    await supabase.auth.getUser();
    await flush();
    expect(stored()).toBe(JSON.stringify(s));
    expect(signOuts()).toBe(0);
    expect(profileReads()).toEqual([]);
    expect(signInNotice()).toBeNull();
  });

  it('no version header and the older error_code field: auth-js signs out on it, so the check runs, and the sentence follows the SIGNED_OUT', async () => {
    store(session(U1));
    net.user = () => json(403, { error_code: 'session_not_found', msg: GONE_MESSAGE }, null);
    net.profile = DISABLED_ROW;
    const { error } = await supabase.auth.getUser();
    expect(error?.name).toBe('AuthSessionMissingError');
    expect(profileReads()).toHaveLength(1);
    expect(sentenceAtEvent).toEqual([null]);
    await flush();
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    expect(signOuts()).toBe(1);
  });

  it.each([
    ['bad_jwt (401)', 401, 'bad_jwt'],
    ['user_banned (403): a user read keeps the session', 403, 'user_banned'],
    ['session_not_found in a 502 gateway answer', 502, 'session_not_found'],
  ])('auth-js gets the same answer back for %s: its status and code reach the caller, nothing is read', async (_label, status, code) => {
    const s = session(U1);
    store(s);
    net.user = () => json(status, { code, message: 'Made-up message' });
    net.profile = DISABLED_ROW;
    const { error } = await supabase.auth.getUser();
    await flush();
    expect(error).toMatchObject({ status });
    if (status !== 502) expect(error).toMatchObject({ name: 'AuthApiError', code });
    expect(stored()).toBe(JSON.stringify(s));
    expect(profileReads()).toEqual([]);
    expect(signInNotice()).toBeNull();
  });

  it('a body that cannot be read: auth-js fails its own read as it always did (AuthUnknownError), the session kept', async () => {
    const s = session(U1);
    store(s);
    net.user = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('connection lost'));
          },
        }),
        { status: 403, headers: { 'x-supabase-api-version': '2024-01-01' } },
      );
    const { error } = await supabase.auth.getUser();
    expect(error?.name).toBe('AuthUnknownError');
    expect(stored()).toBe(JSON.stringify(s));
    expect(profileReads()).toEqual([]);
  });

  it.each([
    ['a plain 401 (the token was refused)', () => json(401, { code: 'PGRST301', message: 'JWT expired' })],
    ['a 503', () => json(503, { message: 'unavailable' })],
    ['a live account (a password change, signed out everywhere)', profileRow(U1, null)],
    ['no row', () => json(200, [])],
    ["another account's row", profileRow(U2, '2026-12-04T10:40:00Z')],
    ['a body that is not ours', () => new Response('<html></html>', { status: 200 })],
  ])('the read answers %s: no sentence, signed out once as before', async (_label, answer) => {
    store(session(U1));
    net.profile = answer;
    await supabase.auth.getUser();
    await flush();
    expect(profileReads()).toHaveLength(1);
    expect(signInNotice()).toBeNull();
    expect(signOuts()).toBe(1);
    expect(stored()).toBeNull();
    expect(logoutCalls()).toEqual([]);
  });

  it('the read fails (no connection): no sentence, signed out once', async () => {
    store(session(U1));
    net.profile = () => Promise.reject(new TypeError('Network request failed'));
    await supabase.auth.getUser();
    await flush();
    expect(signInNotice()).toBeNull();
    expect(signOuts()).toBe(1);
  });

  it(`the read does not answer: auth-js signs out after ${SESSION_REFUSAL_CHECK_TIMEOUT_MS} ms, with no sentence, and a late answer says nothing`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    store(session(U1));
    let late: (() => void) | null = null;
    let abortedSeen = false;
    net.profile = (signal) =>
      new Promise<Response>((resolve) => {
        signal?.addEventListener('abort', () => {
          abortedSeen = true;
        });
        // Answers only when told to, abort or not: a late answer.
        late = () => resolve(DISABLED_ROW());
      });
    const reading = supabase.auth.getUser();
    await vi.advanceTimersByTimeAsync(SESSION_REFUSAL_CHECK_TIMEOUT_MS - 1);
    // Held back: the session is still on the phone.
    expect(stored()).not.toBeNull();
    expect(signOuts()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await reading;
    expect(abortedSeen).toBe(true);
    expect(stored()).toBeNull();
    expect(signOuts()).toBe(1);
    (late as (() => void) | null)?.();
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(signInNotice()).toBeNull();
  });

  it("a different account's session on the phone: nothing is read and nothing is said", async () => {
    const mine = session(U1);
    store(session(U2));
    net.profile = DISABLED_ROW;
    // A user read for another token than the one stored (getUser(jwt)).
    await supabase.auth.getUser(mine.access_token);
    await flush();
    expect(profileReads()).toEqual([]);
    expect(signInNotice()).toBeNull();
  });

  it('the auth server answers the session (200), or cannot answer (503): nothing is checked, nobody is signed out', async () => {
    store(session(U1));
    net.user = () => json(200, { id: U1, aud: 'authenticated', email: 'member@example.test' });
    await supabase.auth.getUser();
    net.user = () => json(503, { message: 'unavailable' });
    await supabase.auth.getUser();
    expect(profileReads()).toEqual([]);
    expect(signOuts()).toBe(0);
    expect(stored()).not.toBeNull();
    expect(signInNotice()).toBeNull();
  });

  it('no check registered (no AuthProvider): auth-js signs out as before, with nothing read', async () => {
    setSessionRefusalCheck(null);
    store(session(U1));
    net.profile = DISABLED_ROW;
    await supabase.auth.getUser();
    await flush();
    expect(profileReads()).toEqual([]);
    expect(signInNotice()).toBeNull();
    expect(signOuts()).toBe(1);
  });
});

describe("the auth server refuses the phone's session: a token refresh", () => {
  it('the access token still lives (refreshed early) and the account is disabled: the sentence after the SIGNED_OUT, signed out once', async () => {
    const s = session(U1, 60);
    store(s);
    net.profile = DISABLED_ROW;
    const { data } = await supabase.auth.getSession();
    expect(data.session).toBeNull();
    expect(profileReads()).toHaveLength(1);
    expect(profileReads()[0]!.authorization).toBe(`Bearer ${s.access_token}`);
    expect(sentenceAtEvent).toEqual([null]);
    await flush();
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    expect(signOuts()).toBe(1);
    expect(logoutCalls()).toEqual([]);
  });

  it('user_banned: the same one read, and the row still decides', async () => {
    store(session(U1, 60));
    net.refresh = () => json(400, { code: 'user_banned', message: 'User is banned' });
    net.profile = DISABLED_ROW;
    await supabase.auth.getSession();
    await flush();
    expect(profileReads()).toHaveLength(1);
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    expect(signOuts()).toBe(1);

    beginDeliberateSignOut()();
    events.length = 0;
    store(session(U1, 60));
    net.profile = profileRow(U1, null);
    await supabase.auth.getSession();
    await flush();
    expect(profileReads()).toHaveLength(2);
    expect(signInNotice()).toBeNull();
    expect(signOuts()).toBe(1);
  });

  it('a refusal auth-js reads no code from (no version header): auth-js still signs out, as on any refused refresh, but nothing is held or read', async () => {
    store(session(U1, 60));
    net.refresh = () => json(400, { code: 'refresh_token_not_found', message: 'Made-up message' }, null);
    net.profile = DISABLED_ROW;
    await supabase.auth.getSession();
    await flush();
    expect(profileReads()).toEqual([]);
    expect(signInNotice()).toBeNull();
    expect(signOuts()).toBe(1);
  });

  it('the access token has expired: the database refuses it, no sentence, signed out once', async () => {
    store(session(U1, -600));
    net.profile = () => json(401, { code: 'PGRST301', message: 'JWT expired' });
    await supabase.auth.getSession();
    await flush();
    expect(signInNotice()).toBeNull();
    expect(signOuts()).toBe(1);
  });
});

describe('a deliberate sign-out', () => {
  it('while the answer is held: the sentence the check finds is never kept, and auth-js signs out once', async () => {
    store(session(U1));
    let answer: (() => void) | null = null;
    net.profile = () =>
      new Promise<Response>((resolve) => {
        answer = () => resolve(DISABLED_ROW());
      });
    const reading = supabase.auth.getUser();
    await flush();
    expect(profileReads()).toHaveLength(1);
    // Sign out, tapped during the hold: it waits for auth-js's lock.
    const end = beginDeliberateSignOut();
    const signingOut = supabase.auth.signOut({ scope: 'local' });
    (answer as (() => void) | null)?.();
    await reading;
    await signingOut;
    await flush();
    expect(signInNotice()).toBeNull();
    end();
    await flush();
    expect(signInNotice()).toBeNull();
    expect(stored()).toBeNull();
    // auth-js's own on the refusal, then the deliberate one's.
    expect(signOuts()).toBe(2);
  });

  it('clears a sentence already kept, as it starts and as it ends', async () => {
    store(session(U1));
    net.profile = DISABLED_ROW;
    await supabase.auth.getUser();
    await flush();
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    const end = beginDeliberateSignOut();
    expect(signInNotice()).toBeNull();
    // Anything said while it runs (the disabled account's own sign-out) goes too.
    noteSignInNotice(ACCOUNT_DISABLED_MESSAGE);
    end();
    expect(signInNotice()).toBeNull();
  });
});

describe('reading a refusal off the answer, as auth-js reads it', () => {
  const AUTH = `${project.address}/auth/v1`;
  const USER = `${AUTH}/user`;
  const REFRESH = `${AUTH}/token?grant_type=refresh_token`;
  const userInit = (token: string): RequestInit => ({
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, apikey: 'k' },
  });
  const refreshInit: RequestInit = { method: 'POST', body: JSON.stringify({ refresh_token: 'r1' }) };
  const answer = (status: number, body: unknown, version: string | null = '2024-01-01') => ({
    status,
    headers: new Headers(version === null ? {} : { 'X-Supabase-Api-Version': version }),
    text: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const user = { via: 'user', accessToken: 't1' };
  const refresh = { via: 'refresh', refreshToken: 'r1' };

  it.each([
    ['session_not_found, 2024-01-01', answer(403, { code: 'session_not_found' }), user],
    ['session_not_found in a 500', answer(500, { code: 'session_not_found' }), user],
    ['a later version', answer(403, { code: 'session_not_found' }, '2025-06-30'), user],
    ['no header: error_code', answer(403, { error_code: 'session_not_found' }, null), user],
    ['header, no code: error_code', answer(403, { error_code: 'session_not_found' }), user],
    ['no header: code is not read', answer(403, { code: 'session_not_found' }, null), null],
    ['an older version: code is not read', answer(403, { code: 'session_not_found' }, '2023-12-31'), null],
    ['with the header, code wins over error_code', answer(403, { code: 'bad_jwt', error_code: 'session_not_found' }), null],
    ['bad_jwt', answer(401, { code: 'bad_jwt' }), null],
    ['user_banned (the user read keeps the session)', answer(403, { code: 'user_banned' }), null],
    ['a gateway answer', answer(503, { code: 'session_not_found' }), null],
    ['a Cloudflare answer', answer(522, { code: 'session_not_found' }), null],
    ['not JSON', answer(403, 'nope'), null],
    ['JSON null', answer(403, 'null'), null],
  ])('the user read: %s', (_label, a, expected) => {
    expect(readSessionRefusal(AUTH, USER, userInit('t1'), a)).toEqual(expected);
  });

  it.each([
    ['refresh_token_not_found', answer(400, { code: 'refresh_token_not_found' }), refresh],
    ['session_not_found', answer(403, { code: 'session_not_found' }), refresh],
    ['user_banned', answer(400, { code: 'user_banned' }), refresh],
    ['user_banned, error_code, no header', answer(400, { error_code: 'user_banned' }, null), refresh],
    ['refresh_token_not_found, no header', answer(400, { code: 'refresh_token_not_found' }, null), null],
    ['another code', answer(400, { code: 'refresh_token_already_used' }), null],
  ])('the refresh: %s', (_label, a, expected) => {
    expect(readSessionRefusal(AUTH, REFRESH, refreshInit, a)).toEqual(expected);
  });

  it('only the two auth requests', () => {
    const gone = answer(403, { code: 'session_not_found' });
    expect(readSessionRefusal(AUTH, `${project.address}/rest/v1/x`, userInit('t1'), gone)).toBeNull();
    expect(readSessionRefusal(AUTH, `${AUTH}/token?grant_type=password`, { method: 'POST', body: '{}' }, gone)).toBeNull();
    expect(readSessionRefusal(AUTH, USER, { ...userInit('t1'), method: 'PUT' }, gone)).toBeNull();
  });
});

describe('the fetch', () => {
  const AUTH = `${project.address}/auth/v1`;
  const wrap = (base: () => Promise<Response>, check: SessionRefusalCheck = vi.fn(async () => undefined)) =>
    createSessionRefusalFetch(base as unknown as typeof fetch, {
      authUrl: AUTH,
      check: () => check,
      timeoutMs: 5_000,
    });

  it('every request is sent through the fetch it wraps (writes are still counted)', async () => {
    const base = vi.fn(async () => json(200, {}));
    const f = wrap(base);
    const init = { method: 'POST', body: '{}' };
    await f(`${project.address}/rest/v1/rpc/x`, init);
    await f(`${AUTH}/user`, { method: 'GET' });
    expect(base.mock.calls).toEqual([
      [`${project.address}/rest/v1/rpc/x`, init],
      [`${AUTH}/user`, { method: 'GET' }],
    ]);
  });

  it('every other request, and a gateway answer, goes back as it came, its body unread', async () => {
    for (const [url, res] of [
      [`${project.address}/rest/v1/items`, json(401, { code: 'x' })],
      [`${AUTH}/user`, json(502, { code: 'session_not_found' })],
      [`${AUTH}/user`, json(200, { id: U1 })],
    ] as const) {
      const check = vi.fn(async () => undefined);
      expect(await wrap(async () => res, check)(url, { method: 'GET' })).toBe(res);
      expect(res.bodyUsed).toBe(false);
      expect(check).not.toHaveBeenCalled();
    }
  });

  it('an auth answer is read once, here, and auth-js gets a new one: the same status, status text, headers and text', async () => {
    const res = json(401, { code: 'bad_jwt', message: 'Made-up message' });
    const check = vi.fn(async () => undefined);
    const back = await wrap(async () => res, check)(`${AUTH}/user`, { method: 'GET', headers: { Authorization: 'Bearer t1' } });
    expect(back).not.toBe(res);
    expect(res.bodyUsed).toBe(true);
    expect(back.status).toBe(401);
    expect(back.ok).toBe(false);
    expect(back.statusText).toBe('Made-up status text');
    expect(back.headers.get('x-supabase-api-version')).toBe('2024-01-01');
    expect(back.headers.get('content-type')).toBe('application/json');
    expect(back.bodyUsed).toBe(false);
    expect(await back.text()).toBe(JSON.stringify({ code: 'bad_jwt', message: 'Made-up message' }));
    expect(check).not.toHaveBeenCalled();
  });

  it('a refusal: the check runs, and its signal aborts as the answer goes back', async () => {
    let seen: AbortSignal | null = null;
    const check = vi.fn(async (_r: SessionRefusal, signal: AbortSignal) => {
      seen = signal;
      expect(signal.aborted).toBe(false);
    });
    const back = await wrap(async () => SESSION_GONE(), check)(`${AUTH}/user`, {
      method: 'GET',
      headers: { Authorization: 'Bearer t1' },
    });
    expect(check).toHaveBeenCalledWith({ via: 'user', accessToken: 't1' }, expect.anything());
    expect((seen as AbortSignal | null)?.aborted).toBe(true);
    expect(await back.json()).toMatchObject({ code: 'session_not_found' });
  });
});

describe('the pending sentence', () => {
  const tokens = (userId: string, n: number): StoredSessionTokens => ({
    userId,
    accessToken: jwt({ sub: userId, session_id: `p-${n}` }, `t-${n}`),
    refreshToken: `refresh-${n}`,
  });
  const make = () => {
    const box: { now: StoredSessionTokens | null; unreadable: boolean } = { now: null, unreadable: false };
    const note = vi.fn();
    const notice = createRefusalNotice({
      storedSession: async () => {
        if (box.unreadable) throw new Error('locked keychain');
        return box.now;
      },
      note,
      pendingMs: REFUSAL_NOTICE_PENDING_MS,
    });
    return { box, note, notice };
  };
  const who = { userId: U1, sessionId: 'p-1' };

  it('is kept only on a SIGNED_OUT after the answer went back, with the session gone', async () => {
    const { box, note, notice } = make();
    const ctrl = new AbortController();
    box.now = tokens(U1, 1);
    notice.hold(who, notice.epoch(), ctrl.signal);
    // Not yet released: a SIGNED_OUT now is not the one that follows it.
    notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(note).not.toHaveBeenCalled();
    ctrl.abort();
    box.now = null;
    notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(note).toHaveBeenCalledTimes(1);
    // Kept once: it is no longer pending.
    notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(note).toHaveBeenCalledTimes(1);
  });

  it('the session is still stored at the SIGNED_OUT, or cannot be read: dropped', async () => {
    for (const unreadable of [false, true]) {
      const { box, note, notice } = make();
      const ctrl = new AbortController();
      box.now = tokens(U1, 1);
      box.unreadable = unreadable;
      notice.hold(who, notice.epoch(), ctrl.signal);
      ctrl.abort();
      notice.onAuthEvent('SIGNED_OUT', false);
      await flush();
      box.now = null;
      box.unreadable = false;
      notice.onAuthEvent('SIGNED_OUT', false);
      await flush();
      expect(note).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['SIGNED_IN', true],
    ['TOKEN_REFRESHED', true],
    ['USER_UPDATED', true],
  ])('%s (a session still here) drops it', async (event, hasSession) => {
    const { note, notice } = make();
    const ctrl = new AbortController();
    notice.hold(who, notice.epoch(), ctrl.signal);
    ctrl.abort();
    notice.onAuthEvent(event, hasSession);
    notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(note).not.toHaveBeenCalled();
  });

  it(`no SIGNED_OUT within ${REFUSAL_NOTICE_PENDING_MS} ms of the release: dropped`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const a = make();
    const b = make();
    const ca = new AbortController();
    const cb = new AbortController();
    a.notice.hold(who, a.notice.epoch(), ca.signal);
    b.notice.hold(who, b.notice.epoch(), cb.signal);
    ca.abort();
    cb.abort();
    await vi.advanceTimersByTimeAsync(REFUSAL_NOTICE_PENDING_MS - 1);
    a.notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    await vi.advanceTimersByTimeAsync(1);
    b.notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(a.note).toHaveBeenCalledTimes(1);
    expect(b.note).not.toHaveBeenCalled();
  });

  it('a deliberate sign-out drops it, and none is held until it ends', async () => {
    const { note, notice } = make();
    const c1 = new AbortController();
    notice.hold(who, notice.epoch(), c1.signal);
    const end = notice.suppress();
    c1.abort();
    notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(note).not.toHaveBeenCalled();

    const c2 = new AbortController();
    notice.hold(who, notice.epoch(), c2.signal);
    c2.abort();
    notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(note).not.toHaveBeenCalled();

    end();
    end();
    const c3 = new AbortController();
    notice.hold(who, notice.epoch(), c3.signal);
    c3.abort();
    notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(note).toHaveBeenCalledTimes(1);
  });

  it('a hold is refused when anything dropped since the check began, or the answer already went back', async () => {
    const { note, notice } = make();
    const began = notice.epoch();
    notice.onAuthEvent('SIGNED_IN', true);
    const c1 = new AbortController();
    notice.hold(who, began, c1.signal);
    c1.abort();
    notice.onAuthEvent('SIGNED_OUT', false);

    const c2 = new AbortController();
    c2.abort();
    notice.hold(who, notice.epoch(), c2.signal);
    notice.onAuthEvent('SIGNED_OUT', false);
    await flush();
    expect(note).not.toHaveBeenCalled();
  });
});

describe('the check', () => {
  const tokens = (userId: string, n: number, sessionId = `c-${n}`): StoredSessionTokens => ({
    userId,
    accessToken: jwt({ sub: userId, session_id: sessionId }, `t-${n}`),
    refreshToken: `refresh-${n}`,
  });
  const disabled = async () => ({ data: { id: U1, disabled_at: '2026-12-04T10:40:00Z' }, error: null });
  const refusal = (t: StoredSessionTokens): SessionRefusal => ({ via: 'user', accessToken: t.accessToken });
  const fakeNotice = () => {
    const notice = createRefusalNotice({ storedSession: async () => null, note: () => undefined, pendingMs: 1 });
    const hold = vi.spyOn(notice, 'hold');
    return { notice, hold };
  };

  it('once per session, by its id: a refreshed token of the same session reads nothing more, another session is read', async () => {
    const read = vi.fn(disabled);
    const { notice, hold } = fakeNotice();
    let now = tokens(U1, 1, 'c-same');
    const check = createDisabledAtRefusalCheck({ storedSession: async () => now, readOwnProfile: read, notice });
    await check(refusal(now), new AbortController().signal);
    await check(refusal(now), new AbortController().signal);
    now = tokens(U1, 2, 'c-same');
    await check(refusal(now), new AbortController().signal);
    expect(read).toHaveBeenCalledTimes(1);
    expect(hold).toHaveBeenCalledTimes(1);
    expect(hold).toHaveBeenCalledWith({ userId: U1, sessionId: 'c-same' }, expect.any(Number), expect.anything());
    now = tokens(U1, 3, 'c-other');
    await check(refusal(now), new AbortController().signal);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a token that names no session: nothing is read', async () => {
    const read = vi.fn(disabled);
    const { notice, hold } = fakeNotice();
    const now: StoredSessionTokens = { userId: U1, accessToken: jwt({ sub: U1 }, 'no-session'), refreshToken: 'r' };
    const check = createDisabledAtRefusalCheck({ storedSession: async () => now, readOwnProfile: read, notice });
    await check(refusal(now), new AbortController().signal);
    expect(read).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
  });

  it('someone else signed in while the row was read: nothing is held', async () => {
    let now = tokens(U1, 4);
    const first = now;
    const { notice, hold } = fakeNotice();
    const check = createDisabledAtRefusalCheck({
      storedSession: async () => now,
      readOwnProfile: async () => {
        now = tokens(U2, 5);
        return disabled();
      },
      notice,
    });
    await check(refusal(first), new AbortController().signal);
    expect(hold).not.toHaveBeenCalled();
  });

  it('the time runs out while the row is read: nothing is held, though the session is still stored', async () => {
    const ctrl = new AbortController();
    const now = tokens(U1, 6);
    const { notice, hold } = fakeNotice();
    const check = createDisabledAtRefusalCheck({
      storedSession: async () => now,
      readOwnProfile: async () => {
        ctrl.abort();
        return disabled();
      },
      notice,
    });
    await check(refusal(now), ctrl.signal);
    expect(hold).not.toHaveBeenCalled();
  });

  it('hands the hold the epoch read before the row was, so a drop meanwhile refuses it', async () => {
    const now = tokens(U1, 7);
    const { notice, hold } = fakeNotice();
    const before = notice.epoch();
    const check = createDisabledAtRefusalCheck({
      storedSession: async () => now,
      readOwnProfile: async () => {
        notice.suppress()();
        return disabled();
      },
      notice,
    });
    await check(refusal(now), new AbortController().signal);
    expect(hold).toHaveBeenCalledWith(expect.anything(), before, expect.anything());
    expect(notice.epoch()).not.toBe(before);
  });

  it('the stored session cannot be read: nothing is read and nothing is held', async () => {
    const read = vi.fn(disabled);
    const { notice, hold } = fakeNotice();
    const check = createDisabledAtRefusalCheck({
      storedSession: () => Promise.reject(new Error('locked keychain')),
      readOwnProfile: read,
      notice,
    });
    await check({ via: 'user', accessToken: 'x' }, new AbortController().signal);
    expect(read).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
  });
});

describe('wired in', () => {
  const code = (file: string) =>
    readFileSync(path.resolve(__dirname, '../..', file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s+/g, ' ');

  // Mutation caught: the check never registered, so the client never runs it.
  it('the AuthProvider registers the check for as long as it is mounted', () => {
    expect(code('src/lib/auth-context.tsx')).toContain(
      'React.useEffect(() => { setSessionRefusalCheck(checkDisabledAtSessionRefusal); return () => setSessionRefusalCheck(null); }, []);',
    );
  });

  it("the AuthProvider's listener hands every event to the pending sentence, right after the session", () => {
    expect(code('src/lib/auth-context.tsx')).toContain(
      'supabase.auth.onAuthStateChange(async (event, s) => { setSession(s); settleRefusalNotice(event, Boolean(s?.user));',
    );
  });

  it('both deliberate sign-outs (Sign out; the disabled screen and the biometric lock) clear it for their whole run', () => {
    const auth = code('src/lib/auth-context.tsx');
    expect(auth).toContain(
      'note: sendSignedOutNote, }); const endDeliberate = beginDeliberateSignOut(); try {',
    );
    expect(auth).toContain('deviceSteps.release(); endDeliberate(); signingOut.current = false;');
    expect(auth).toContain(
      'unbindTimeoutMs: FALLBACK_UNBIND_TIMEOUT_MS, }); const endDeliberate = beginDeliberateSignOut(); try {',
    );
    expect(auth).toContain('return true; } finally { deviceSteps.release(); endDeliberate(); }');
    // The disabled screen signs out through signOutToFallback.
    expect(code('src/components/account-disabled-screen.tsx')).toContain('const ended = await signOutToFallback();');
  });

  it('the own-profile read refuses redirects', () => {
    expect(code('src/lib/supabase.ts')).toContain("redirect: 'error', signal,");
  });

  it('the bounds: about five seconds held, two pending', () => {
    expect(SESSION_REFUSAL_CHECK_TIMEOUT_MS).toBe(5_000);
    expect(REFUSAL_NOTICE_PENDING_MS).toBe(2_000);
  });
});
