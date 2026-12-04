import { ACCOUNT_DISABLED_MESSAGE } from '@stockpilot/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { effectCallback } from './__fixtures__/screen-functions';
import {
  beginDeliberateSignOut,
  checkDisabledAtSessionRefusal,
  settleRefusalNotice,
  signOutDisabledAccount,
} from './account-disabled-sign-out';
import { setAccountGateState } from './account-disabled-state';
import {
  __resetSessionEndedForTests,
  AUTH_SIGN_IN_ROUTE,
  AUTH_WELCOME_ROUTE,
  clearSessionEnded,
  isInvoluntarySessionEnd,
  markSessionEnded,
  signedOutRoute,
} from './account-eviction';
import { authStorageKeyFor, type StoredSessionTokens } from './auth-storage';
import { setMonotonicClockForTests } from './monotonic-clock';
import { createRefusalNotice, REFUSAL_NOTICE_PENDING_MS } from './session-refusal';
import {
  beginSignInVisit,
  clearSignInNotice,
  expectSignInNotice,
  noteSignInNotice,
  SIGN_IN_NOTICE_SEEN_MS,
  signInNotice,
  signInNoticeOwed,
} from './sign-in-notice';
import { setSessionRefusalCheck, supabase } from './supabase';

/**
 * WHERE A SIGNED-OUT PHONE LANDS (walk F2 step 2 on ac6cbee24, walk F3 on
 * 347f4e769).
 *
 * F2 step 2: the account disabled, then the member opens Orders. The phone
 * shows "Your access could not be checked" (the set-up hold, which replaces
 * the navigator), then WELCOME with no sentence; the sentence shows only
 * once they tap Sign in. Twice: once on the auth server's refusal of the
 * session (GET /auth/v1/user 403, one own-profile read, no logout call) and
 * once on the account check (one own-profile read, POST /auth/v1/logout 403).
 * F1 run D, the same requests: straight to Sign in with the sentence.
 *
 * Walk F3 found what chose Welcome: a stockpilot://welcome link opened
 * earlier in the same app process (the walk opens it to reach Welcome).
 * Without it, every run landed on Sign in with the sentence; with it, the
 * runs where the hold came up landed on Welcome. Not the latch and not this
 * file's redirect. A link that arrives while the app runs is dispatched to
 * the navigation container as a navigate to its one route, the app's root
 * layout, carrying the link's screens as that route's params ((auth), then
 * welcome), and they stay there for the rest of the process. When a gate
 * (the set-up hold here) has replaced RootGate's Stack and the Stack mounts
 * again, its first screen, (auth) (the first Stack.Screen in
 * app/_layout.tsx), takes those params as its initial params (expo-router
 * 57's useNavigationBuilder), so the auth group opens on Welcome. The auth
 * group is then already shown, so the redirect effect does nothing and
 * signedOutRoute() is not read. Without the link the auth group opens on its
 * first screen, sign-in. app/_layout.tsx was the same on main; RootGate now
 * clears that auth-group leftover when a gate replaces its Stack
 * (lib/link-leftover.ts, gate-link-leftover.test.ts).
 *
 * What runs here is the other way out, with no gate: the redirect effect
 * choosing by signedOutRoute(), which follows the sentence (kept, or on its
 * way) as well as the session-ended latch.
 *
 * Run here on the real client supabase.ts creates (auth-js 2.105.1), the
 * real disabled sign-out and refusal check (account-disabled-sign-out.ts),
 * the AuthProvider listener's own steps in its order (auth-context.tsx:
 * settleRefusalNotice, then the latch on an involuntary SIGNED_OUT, the
 * sentence cleared on SIGNED_IN), and the root gate's redirect effect read
 * from app/_layout.tsx and run. Only the Keychain and the network are faked.
 *
 * Made-up data only (the repository is public).
 */

const project = vi.hoisted(() => {
  const address = 'https://project-ref.example.test';
  process.env.EXPO_PUBLIC_SUPABASE_URL = address;
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'public-value-for-tests';
  return { address };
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

const KEY = authStorageKeyFor(project.address);
const U1 = '0d000000-0000-0000-0000-0000000000c1';
const U2 = '0d000000-0000-0000-0000-0000000000d2';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims: Record<string, unknown>, tail: string) =>
  `${b64({ alg: 'HS256' })}.${b64(claims)}.${tail}`;
let serial = 0;
function session(userId: string) {
  serial += 1;
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return {
    access_token: jwt({ sub: userId, session_id: `landing-${serial}`, exp }, `made-up-${serial}`),
    refresh_token: `refresh-made-up-${serial}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    user: { id: userId, email: `member-${serial}@example.test`, aud: 'authenticated' },
  };
}
const stored = () => keychain.get(KEY) ?? null;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
  });
const SESSION_GONE = () =>
  json(403, { code: 'session_not_found', message: 'Session from session_id claim in JWT does not exist' });
const profileRow = (userId: string, disabledAt: string | null) => () =>
  json(200, [{ id: userId, disabled_at: disabledAt }]);

/** The network, as each test sets it. */
const net = {
  sent: [] as string[],
  user: SESSION_GONE as () => Response,
  logout: SESSION_GONE as () => Response,
  profile: profileRow(U1, '2026-12-04T12:26:34Z') as () => Response,
  token: (() => json(400, { code: 'invalid_credentials' })) as () => Response,
};

/** Lets every promise already due settle (the Keychain read a SIGNED_OUT starts). */
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

// ── The root gate ─────────────────────────────────────────────────────────

const replaced: string[] = [];
const router = { replace: (to: string) => replaced.push(to) };

/**
 * One run of RootGate's redirect effect (app/_layout.tsx), as written, for a
 * render that saw `view`. Nothing gates it here: no disabled screen, no code
 * screen, no set-up hold.
 */
function redirect(view: { session: object | null; segments: string[] }): void {
  effectCallback<() => void>('app/_layout.tsx', "const inAuthGroup = segments[0] === '(auth)';", {
    loading: false,
    accountGate: { state: 'ok' },
    mfaRequired: false,
    setUpHold: null,
    session: view.session,
    segments: view.segments,
    router,
    signedOutRoute,
    clearSessionEnded,
  })();
}

/**
 * F2 step 2 after the SIGNED_OUT: the navigator mounted again (the hold gone)
 * on its first screen, (auth)/sign-in, in a render that still held the
 * session; then the render with no session, where the replace to '/' went.
 * Returns where the phone was last sent.
 */
function heldSessionThenSignedOut(heldSession: object): string | undefined {
  redirect({ session: heldSession, segments: ['(auth)', 'sign-in'] });
  redirect({ session: null, segments: ['(drawer)', '(tabs)'] });
  return replaced.at(-1);
}

/** The ordinary order: the first render with no session, still on Orders. */
function signedOutOnOrders(): string | undefined {
  redirect({ session: null, segments: ['(drawer)', 'orders'] });
  return replaced.at(-1);
}

// ── The AuthProvider's listener (auth-context.tsx), its routing steps ─────

const events: string[] = [];
/** Run inside the SIGNED_OUT, after the listener's own steps (a render's effect before anything else). */
let atSignedOut: (() => void) | null = null;
let unsubscribe: (() => void) | null = null;

beforeAll(async () => {
  await supabase.auth.initialize();
  await supabase.auth.stopAutoRefresh();
});

let now = 0;
beforeEach(() => {
  now = 50_000;
  setMonotonicClockForTests(() => now);
  keychain.clear();
  beginDeliberateSignOut()();
  __resetSessionEndedForTests();
  setAccountGateState('ok');
  net.sent = [];
  net.user = SESSION_GONE;
  net.logout = SESSION_GONE;
  net.profile = profileRow(U1, '2026-12-04T12:26:34Z');
  net.token = () => json(400, { code: 'invalid_credentials' });
  events.length = 0;
  replaced.length = 0;
  atSignedOut = null;
  setSessionRefusalCheck(checkDisabledAtSessionRefusal);
  const { data } = supabase.auth.onAuthStateChange((event, s) => {
    if (event === 'INITIAL_SESSION') return;
    events.push(event);
    settleRefusalNotice(event, Boolean(s?.user));
    if (event === 'SIGNED_OUT' || !s?.user) {
      if (isInvoluntarySessionEnd(event, Boolean(s?.user))) markSessionEnded();
      atSignedOut?.();
      return;
    }
    if (event === 'SIGNED_IN') clearSignInNotice();
  });
  unsubscribe = () => data.subscription.unsubscribe();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input);
      net.sent.push(url.replace(project.address, ''));
      if (url === `${project.address}/auth/v1/user`) return net.user();
      if (url.startsWith(`${project.address}/auth/v1/logout`)) return net.logout();
      if (url.startsWith(`${project.address}/auth/v1/token?grant_type=password`)) return net.token();
      if (url.startsWith(`${project.address}/rest/v1/user_profiles?`)) return net.profile();
      return json(404, { message: 'not in this test' });
    }),
  );
});

afterEach(() => {
  unsubscribe?.();
  setSessionRefusalCheck(null);
  vi.unstubAllGlobals();
  setMonotonicClockForTests(null);
  beginDeliberateSignOut()();
});

function signIn(userId: string) {
  const s = session(userId);
  keychain.set(KEY, JSON.stringify(s));
  return s;
}
const signOuts = () => events.filter((e) => e === 'SIGNED_OUT').length;

describe('a disabled sign-out lands on the sign-in screen with the sentence (walk F2 step 2)', () => {
  it('the account check and the API 401 (signOutDisabledAccount): to Sign in, even when the latch was taken down after the SIGNED_OUT', async () => {
    const s = signIn(U1);
    await expect(signOutDisabledAccount(U1)).resolves.toBe(true);
    // F2 try 2's requests: the local sign-out's POST /logout, refused 403,
    // and the session gone from the phone, signed out once.
    expect(net.sent).toEqual(['/auth/v1/logout?scope=local']);
    expect(stored()).toBeNull();
    expect(signOuts()).toBe(1);
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);

    // F2's landing: the held session's render takes the latch down, and the
    // redirect after it still sends the phone to the sign-in screen.
    expect(heldSessionThenSignedOut(s)).toBe(AUTH_SIGN_IN_ROUTE);
    expect(replaced).toEqual(['/', AUTH_SIGN_IN_ROUTE]);
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
  });

  it('the ordinary order (F1 run D, F2 step 1): to Sign in, as before', async () => {
    signIn(U1);
    await signOutDisabledAccount(U1);
    expect(signedOutOnOrders()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
  });

  it("the auth server's refusal (F2 try 1, walk step 1): to Sign in, the sentence kept after the SIGNED_OUT", async () => {
    const s = signIn(U1);
    const { error } = await supabase.auth.getUser();
    expect(error?.name).toBe('AuthSessionMissingError');
    // F2 try 1's requests: the user read refused, one read of the account's
    // own row, no logout call; signed out once, by auth-js.
    expect(net.sent).toEqual([
      '/auth/v1/user',
      `/rest/v1/user_profiles?select=id,disabled_at&id=eq.${U1}`,
    ]);
    expect(signOuts()).toBe(1);
    await flush();
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    expect(heldSessionThenSignedOut(s)).toBe(AUTH_SIGN_IN_ROUTE);
  });

  it('the refusal: chosen at the SIGNED_OUT itself, before the read that keeps the sentence has answered', async () => {
    const s = signIn(U1);
    let landing: string | undefined;
    let sentenceThen: string | null = 'not run';
    atSignedOut = () => {
      sentenceThen = signInNotice();
      landing = heldSessionThenSignedOut(s);
    };
    await supabase.auth.getUser();
    // Not said yet, but already on its way: the landing is the sign-in screen.
    expect(sentenceThen).toBeNull();
    expect(landing).toBe(AUTH_SIGN_IN_ROUTE);
    await flush();
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
  });

  it('on its way only from the SIGNED_OUT until the read answers: a session still stored, a drop, or the time ends it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const box = { stored: null as StoredSessionTokens | null };
      const notice = createRefusalNotice({
        storedSession: async () => box.stored,
        note: () => noteSignInNotice(ACCOUNT_DISABLED_MESSAGE),
        expect: expectSignInNotice,
        pendingMs: REFUSAL_NOTICE_PENDING_MS,
      });
      const who = { userId: U1, sessionId: 'landing-unit' };
      const held = () => {
        const ctrl = new AbortController();
        notice.hold(who, notice.epoch(), ctrl.signal);
        ctrl.abort();
      };

      // Held and released: nothing owed before the SIGNED_OUT.
      held();
      expect(signInNoticeOwed()).toBe(false);
      // The session still stored when the read answers: auth-js did not sign
      // it out, so nothing is said and nothing is owed.
      box.stored = { userId: U1, accessToken: 'made-up-access', refreshToken: 'made-up-refresh' };
      notice.onAuthEvent('SIGNED_OUT', false);
      expect(signInNoticeOwed()).toBe(true);
      await flush();
      expect(signInNotice()).toBeNull();
      expect(signInNoticeOwed()).toBe(false);

      // A deliberate sign-out while it is on its way.
      box.stored = null;
      held();
      notice.onAuthEvent('SIGNED_OUT', false);
      expect(signInNoticeOwed()).toBe(true);
      notice.suppress()();
      expect(signInNoticeOwed()).toBe(false);
      await flush();
      expect(signInNotice()).toBeNull();

      // No SIGNED_OUT at all within the time: never owed.
      held();
      vi.advanceTimersByTime(REFUSAL_NOTICE_PENDING_MS);
      notice.onAuthEvent('SIGNED_OUT', false);
      expect(signInNoticeOwed()).toBe(false);

      // Confirmed gone: kept, and owed as kept.
      held();
      notice.onAuthEvent('SIGNED_OUT', false);
      await flush();
      expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
      expect(signInNoticeOwed()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the walk-passing behaviours still hold (walk F2 steps 3 and 4)', () => {
  it('sessions revoked, the account not disabled: signed out once onto Sign in, with no sentence', async () => {
    const s = signIn(U1);
    net.profile = profileRow(U1, null);
    await supabase.auth.getUser();
    await flush();
    expect(net.sent).toEqual([
      '/auth/v1/user',
      `/rest/v1/user_profiles?select=id,disabled_at&id=eq.${U1}`,
    ]);
    expect(signOuts()).toBe(1);
    expect(signInNotice()).toBeNull();
    expect(signInNoticeOwed()).toBe(false);
    expect(signedOutOnOrders()).toBe(AUTH_SIGN_IN_ROUTE);
    // Nothing owed: the latch alone decides, as before this change.
    replaced.length = 0;
    expect(heldSessionThenSignedOut(s)).toBe(AUTH_WELCOME_ROUTE);
  });

  it('a different account signs in after the disabled sign-out: no sentence', async () => {
    signIn(U1);
    await signOutDisabledAccount(U1);
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    const other = session(U2);
    net.token = () => json(200, other);
    const { error } = await supabase.auth.signInWithPassword({
      email: 'other-member@example.test',
      password: 'made-up-password',
    });
    expect(error).toBeNull();
    expect(events.at(-1)).toBe('SIGNED_IN');
    expect(signInNotice()).toBeNull();
    expect(signInNoticeOwed()).toBe(false);
    // The root gate's way into the app.
    redirect({ session: other, segments: ['(auth)', 'sign-in'] });
    expect(replaced.at(-1)).toBe('/');
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });

  it('leaving Sign in after more than a second ends the sentence, and with it the pull toward Sign in', async () => {
    signIn(U1);
    await signOutDisabledAccount(U1);
    const endVisit = beginSignInVisit();
    now += SIGN_IN_NOTICE_SEEN_MS + 1;
    endVisit();
    expect(signInNotice()).toBeNull();
    expect(signInNoticeOwed()).toBe(false);
  });

  it('a deliberate Sign out lands on Sign in with no sentence, as on main', async () => {
    signIn(U1);
    await signOutDisabledAccount(U1);
    expect(signInNotice()).toBe(ACCOUNT_DISABLED_MESSAGE);
    // Signed in again (the account re-enabled) from the sign-in screen, into the app...
    const again = session(U1);
    net.token = () => json(200, again);
    await supabase.auth.signInWithPassword({
      email: 'member@example.test',
      password: 'made-up-password',
    });
    redirect({ session: again, segments: ['(auth)', 'sign-in'] });
    expect(replaced.at(-1)).toBe('/');
    // ...then Sign out.
    net.logout = () => new Response(null, { status: 204 });
    replaced.length = 0;
    let landing: string | undefined;
    // auth-context.tsx signOut: beginDeliberateSignOut, then signOutDeliberately.
    atSignedOut = () => {
      landing = signedOutOnOrders();
    };
    const end = beginDeliberateSignOut();
    const { error } = await supabase.auth.signOut({ scope: 'global' });
    if (!error) clearSessionEnded();
    end();
    expect(landing).toBe(AUTH_SIGN_IN_ROUTE);
    expect(signInNotice()).toBeNull();
    expect(signInNoticeOwed()).toBe(false);
    // The latch taken down after it, as signOutDeliberately does: the next
    // ordinary sign-out is the marketing screen's again.
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });
});
