import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { ACCOUNT_DISABLED_MESSAGE } from '@stockpilot/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkDisabledAtSessionRefusal } from './account-disabled-sign-out';
import { authStorageKeyFor } from './auth-storage';
import {
  createDisabledAtRefusalCheck,
  createSessionRefusalFetch,
  readSessionRefusal,
  SESSION_REFUSAL_CHECK_TIMEOUT_MS,
  type SessionRefusal,
} from './session-refusal';
import { clearSignInNotice, signInNotice } from './sign-in-notice';
import { setSessionRefusalCheck, supabase } from './supabase';

/**
 * WALK F1 STEP 3, RUN: a disable revokes the account's sessions, and the
 * phone's next word with the auth server (its identity check on a return to
 * the app, a pull's user read, a token refresh) is refused. auth-js signs
 * the phone out itself on that answer. Before it does, the phone checks the
 * account's own profile row once (session-refusal.ts) and the sign-in screen
 * says the account is disabled only when the row says so.
 *
 * Run on the real client supabase.ts creates (real auth-js 2.105.1, the
 * real fetch wrapper), the real check (account-disabled-sign-out.ts) and the
 * real sentence store; only the Keychain and the network are faked.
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
let serial = 0;
/** A made-up session for `userId`, its access token living `lifeS` more seconds. */
function session(userId: string, lifeS = 3600) {
  serial += 1;
  const exp = Math.floor(Date.now() / 1000) + lifeS;
  return {
    access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: userId, session_id: `s-${serial}`, exp })}.made-up-${serial}`,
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

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
  });

const SESSION_GONE = () =>
  json(403, { code: 'session_not_found', message: 'Session from session_id claim in JWT does not exist' });
const REFRESH_GONE = () => json(400, { code: 'refresh_token_not_found', message: 'Invalid Refresh Token: Refresh Token Not Found' });

interface Sent {
  url: string;
  method: string;
  authorization: string | null;
  apikey: string | null;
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

beforeAll(async () => {
  await supabase.auth.initialize();
  await supabase.auth.stopAutoRefresh();
});

const events: string[] = [];
let unsubscribe: (() => void) | null = null;

beforeEach(() => {
  keychain.clear();
  clearSignInNotice();
  net.sent = [];
  net.user = SESSION_GONE;
  net.refresh = REFRESH_GONE;
  net.profile = () => json(200, []);
  events.length = 0;
  // What the AuthProvider registers (auth-context.tsx).
  setSessionRefusalCheck(checkDisabledAtSessionRefusal);
  const { data } = supabase.auth.onAuthStateChange((event) => {
    if (event !== 'INITIAL_SESSION') events.push(event);
  });
  unsubscribe = () => data.subscription.unsubscribe();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const method = init?.method ?? 'GET';
      net.sent.push({ url, method, authorization: headers.get('authorization'), apikey: headers.get('apikey') });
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
  clearSignInNotice();
});

const profileReads = () => net.sent.filter((s) => s.url.includes('/rest/v1/user_profiles'));
const signOuts = () => events.filter((e) => e === 'SIGNED_OUT').length;
const logoutCalls = () => net.sent.filter((s) => s.url.includes('/auth/v1/logout'));

describe("the auth server refuses the phone's session: the user read (return to the app, a pull)", () => {
  it('the account is disabled: the sentence is kept before auth-js signs out, once', async () => {
    const s = session(U1);
    store(s);
    let storedAtRead: string | null = 'not read';
    net.profile = () => {
      storedAtRead = stored();
      return profileRow(U1, '2026-12-04T10:40:00Z')();
    };
    const { data, error } = await supabase.auth.getUser();

    expect(data.user).toBeNull();
    expect(error?.name).toBe('AuthSessionMissingError');
    // One read of the account's own row, with the refused session's own
    // token, while that session was still on the phone.
    expect(profileReads()).toHaveLength(1);
    expect(profileReads()[0]).toMatchObject({
      url: `${project.address}/rest/v1/user_profiles?select=id,disabled_at&id=eq.${U1}`,
      method: 'GET',
      authorization: `Bearer ${s.access_token}`,
      apikey: project.publicValue,
    });
    expect(storedAtRead).toBe(JSON.stringify(s));
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    // auth-js signed out, once; the check itself signed nobody out.
    expect(signOuts()).toBe(1);
    expect(stored()).toBeNull();
    expect(logoutCalls()).toEqual([]);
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
        late = () => resolve(profileRow(U1, '2026-12-04T10:40:00Z')());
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
    expect(signInNotice()).toBeNull();
  });

  it("a different account's session on the phone: nothing is read and nothing is said", async () => {
    const mine = session(U1);
    store(session(U2));
    net.profile = profileRow(U1, '2026-12-04T10:40:00Z');
    // A user read for another token than the one stored (getUser(jwt)).
    await supabase.auth.getUser(mine.access_token);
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
    net.profile = profileRow(U1, '2026-12-04T10:40:00Z');
    await supabase.auth.getUser();
    expect(profileReads()).toEqual([]);
    expect(signInNotice()).toBeNull();
    expect(signOuts()).toBe(1);
  });
});

describe("the auth server refuses the phone's session: a token refresh", () => {
  it('the access token still lives (refreshed early) and the account is disabled: the sentence, signed out once', async () => {
    const s = session(U1, 60);
    store(s);
    net.profile = profileRow(U1, '2026-12-04T10:40:00Z');
    const { data } = await supabase.auth.getSession();
    expect(data.session).toBeNull();
    expect(profileReads()).toHaveLength(1);
    expect(profileReads()[0]!.authorization).toBe(`Bearer ${s.access_token}`);
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    expect(signOuts()).toBe(1);
    expect(logoutCalls()).toEqual([]);
  });

  it('the access token has expired: the database refuses it, no sentence, signed out once', async () => {
    store(session(U1, -600));
    net.profile = () => json(401, { code: 'PGRST301', message: 'JWT expired' });
    await supabase.auth.getSession();
    expect(signInNotice()).toBeNull();
    expect(signOuts()).toBe(1);
  });
});

describe('reading a refusal off the answer', () => {
  const AUTH = `${project.address}/auth/v1`;
  const userInit = (token: string): RequestInit => ({
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, apikey: 'k' },
  });

  it('only a session that no longer exists counts, and auth-js still reads the answer', async () => {
    const res = SESSION_GONE();
    expect(await readSessionRefusal(AUTH, `${AUTH}/user`, userInit('t1'), res)).toEqual({
      via: 'user',
      accessToken: 't1',
    });
    // The original body is untouched.
    expect(await res.json()).toMatchObject({ code: 'session_not_found' });
    for (const other of [
      json(401, { code: 'bad_jwt' }),
      json(403, { code: 'user_banned' }),
      json(503, { code: 'session_not_found' }),
      new Response('nope', { status: 403 }),
    ]) {
      expect(await readSessionRefusal(AUTH, `${AUTH}/user`, userInit('t1'), other)).toBeNull();
    }
    // The older error_code field, as auth-js also reads it.
    expect(
      await readSessionRefusal(AUTH, `${AUTH}/user`, userInit('t1'), json(403, { error_code: 'session_not_found' })),
    ).toEqual({ via: 'user', accessToken: 't1' });
    // Not the auth server's user read.
    expect(await readSessionRefusal(AUTH, `${project.address}/rest/v1/x`, userInit('t1'), SESSION_GONE())).toBeNull();
    expect(
      await readSessionRefusal(AUTH, `${AUTH}/token?grant_type=password`, { method: 'POST', body: '{}' }, REFRESH_GONE()),
    ).toBeNull();
    expect(
      await readSessionRefusal(
        AUTH,
        `${AUTH}/token?grant_type=refresh_token`,
        { method: 'POST', body: JSON.stringify({ refresh_token: 'r1' }) },
        REFRESH_GONE(),
      ),
    ).toEqual({ via: 'refresh', refreshToken: 'r1' });
  });

  it('every request is sent through the fetch it wraps (writes are still counted)', async () => {
    const base = vi.fn(async () => json(200, {}));
    const f = createSessionRefusalFetch(base as unknown as typeof fetch, {
      authUrl: AUTH,
      check: () => async () => undefined,
      timeoutMs: 5_000,
    });
    const init = { method: 'POST', body: '{}' };
    await f(`${project.address}/rest/v1/rpc/x`, init);
    await f(`${AUTH}/user`, { method: 'GET' });
    expect(base.mock.calls).toEqual([
      [`${project.address}/rest/v1/rpc/x`, init],
      [`${AUTH}/user`, { method: 'GET' }],
    ]);
  });

  it('every other request goes back as it came, its body unread', async () => {
    const answer = json(401, { code: 'x' });
    const base = vi.fn(async () => answer);
    const check = vi.fn(async () => undefined);
    const f = createSessionRefusalFetch(base as unknown as typeof fetch, {
      authUrl: AUTH,
      check: () => check,
      timeoutMs: 5_000,
    });
    expect(await f(`${project.address}/rest/v1/items`, { method: 'GET' })).toBe(answer);
    expect(answer.bodyUsed).toBe(false);
    expect(check).not.toHaveBeenCalled();
  });
});

describe('the check', () => {
  const tokens = (userId: string, n: number) => ({
    userId,
    accessToken: `access-${n}`,
    refreshToken: `refresh-${n}`,
  });
  const disabled = async () => ({ data: { id: U1, disabled_at: '2026-12-04T10:40:00Z' }, error: null });
  const refusal = (n: number): SessionRefusal => ({ via: 'user', accessToken: `access-${n}` });

  it('once per session: a second refusal of the same session reads nothing more', async () => {
    const read = vi.fn(disabled);
    const note = vi.fn();
    const check = createDisabledAtRefusalCheck({
      storedSession: async () => tokens(U1, 1),
      readOwnProfile: read,
      note,
    });
    await check(refusal(1), new AbortController().signal);
    await check(refusal(1), new AbortController().signal);
    expect(read).toHaveBeenCalledTimes(1);
    expect(note).toHaveBeenCalledTimes(1);
  });

  it('someone else signed in while the row was read: nothing is said', async () => {
    let now = tokens(U1, 2);
    const note = vi.fn();
    const check = createDisabledAtRefusalCheck({
      storedSession: async () => now,
      readOwnProfile: async () => {
        now = tokens(U2, 3);
        return disabled();
      },
      note,
    });
    await check(refusal(2), new AbortController().signal);
    expect(note).not.toHaveBeenCalled();
  });

  it('the time runs out while the row is read: nothing is said, though the session is still stored', async () => {
    const ctrl = new AbortController();
    const note = vi.fn();
    const check = createDisabledAtRefusalCheck({
      storedSession: async () => tokens(U1, 5),
      readOwnProfile: async () => {
        ctrl.abort();
        return disabled();
      },
      note,
    });
    await check(refusal(5), ctrl.signal);
    expect(note).not.toHaveBeenCalled();
  });

  it('the stored session cannot be read: nothing is read and nothing is said', async () => {
    const read = vi.fn(disabled);
    const note = vi.fn();
    const check = createDisabledAtRefusalCheck({
      storedSession: () => Promise.reject(new Error('locked keychain')),
      readOwnProfile: read,
      note,
    });
    await check(refusal(4), new AbortController().signal);
    expect(read).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();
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

  it('the bound is about five seconds', () => {
    expect(SESSION_REFUSAL_CHECK_TIMEOUT_MS).toBe(5_000);
  });
});
