// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { NextRequest } from 'next/server';

/**
 * Security invariant (docket S84): a pressed portal invitation hands the
 * browser a pass for exactly the account and customer its link names, in a
 * short-lived HttpOnly cookie sent to the portal only, never in the address,
 * and only when the session GoTrue made is the link's account. No other press
 * leaves one, and a press that leaves none clears an earlier one.
 *
 * Runs the REAL @supabase/ssr server client and auth-js against a fake Auth
 * server (as route.recipient-session.test.ts). Placeholder values only.
 */

const SIGNING_INPUT = vi.hoisted(() => 'test-only-signing-input');

let jar = new Map<string, string>();
/** Every cookie write, in order, as `name=value` ('' when it removes one). */
const writes: string[] = [];
vi.mock('server-only', () => ({}));
vi.mock('next/headers', async () => {
  const { cookieStoreOver } = await import('@/test/auth-session-fixture');
  return {
    cookies: async () => {
      const store = cookieStoreOver(jar);
      return {
        ...store,
        set: (name: string, value: string) => {
          writes.push(`${name}=${value}`);
          store.set(name, value);
        },
      };
    },
  };
});
vi.mock('@/lib/env', async () => {
  const f = await import('@/test/auth-session-fixture');
  return {
    env: {
      NEXT_PUBLIC_SUPABASE_URL: f.FIXTURE_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: f.FIXTURE_ANON_KEY,
      NEXT_PUBLIC_APP_URL: 'https://app.example.com',
      SUPABASE_SERVICE_ROLE_KEY: SIGNING_INPUT,
    },
  };
});
const completeEmailChange = vi.fn(async (_args: { userId: string }) => ({}));
vi.mock('@/server/services/email-change', () => ({
  completeEmailChange: (args: { userId: string }) => completeEmailChange(args),
  EMAIL_CHANGE_RETURN_PATH: '/dashboard/settings/profile',
}));
const reportError = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@/lib/error-reporter', () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));
// A sign-in by emailed link notes its device AFTER the answer (part 3, sign-in
// alerts). In production that work runs once the answer has left; here it is
// held, so the requests and cookie writes above are the answer's own, and one
// test below runs it.
const deferred: Array<() => Promise<unknown>> = [];
vi.mock('@/server/services/lib/defer', () => ({
  defer: (fn: () => Promise<unknown>) => {
    deferred.push(fn);
  },
  keepAlive: () => {},
}));
const noteLoginDevice = vi.fn(async (_args: Record<string, unknown>) => {});
vi.mock('@/lib/auth/login-device', () => ({
  noteLoginDevice: (args: Record<string, unknown>) => noteLoginDevice(args),
}));

import { signConfirmRecipient } from '@/lib/auth/confirm-recipient';
import { PORTAL_INVITE_PASS_COOKIE, verifyPortalInvitePass } from '@/lib/auth/portal-invite-pass';
import {
  FIXTURE_AUTH_COOKIE,
  FIXTURE_SUPABASE_URL,
  makeSigningKey,
  sessionClaims,
  signAccessToken,
  type SigningKey,
} from '@/test/auth-session-fixture';

import { PRESS_GATE_PASSED_FIELD, PRESS_GATE_PASSED_VALUE } from './press-gate';
import { POST } from './route';

const BASE = 'https://app.example.com';
/** The account the link names, and the one a wrong session would be for. */
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '33333333-3333-4333-8333-333333333333';
/** GoTrue's hashed tokens are sha224 in hex: 56 characters. */
const HASH_A = 'ab'.repeat(28);
/** A dull stand-in for the refresh credential; nothing here refreshes. */
const REFRESH_REF = 'refresh-ref-2';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';

let projectKey: SigningKey;
/** The account GoTrue's /verify makes a session for. */
let sessionUser = USER_A;
/**
 * /verify answers as for the first of an email change's two confirmations:
 * the confirmation is recorded and no session is made.
 */
let firstOfTwo = false;
/** Requests that reached the fake Auth server, as `METHOD /path?query`. */
let requests: string[] = [];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function authServer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
  );
  const base = `${FIXTURE_SUPABASE_URL}/auth/v1`;
  if (!url.href.startsWith(base)) throw new Error(`unexpected request: ${url.pathname}`);
  const path = url.pathname.slice(new URL(base).pathname.length);
  // The account the press re-reads (not listed in `requests`, which are the
  // session libraries' own calls): it still holds the pending email change
  // the link was made for (its request time is now, so a link signed now is
  // that request's own).
  if ((init?.method ?? 'GET') === 'GET' && path.startsWith('/admin/users/')) {
    return json(200, {
      id: path.split('/').pop(),
      aud: 'authenticated',
      email: 'person@example.com',
      new_email: 'next@example.com',
      email_change_sent_at: new Date().toISOString(),
    });
  }
  requests.push(`${init?.method ?? 'GET'} ${path}${url.search}`);
  if (path === '/verify') {
    if (firstOfTwo) {
      return json(200, {
        msg: 'Confirmation link accepted. Please proceed to confirm link sent to the other email',
        code: '200',
      });
    }
    const claims = sessionClaims({ sub: sessionUser });
    const jwt = await signAccessToken(projectKey, claims);
    return json(200, {
      access_token: jwt,
      expires_in: 3600,
      expires_at: claims.exp,
      refresh_token: REFRESH_REF,
      user: {
        id: sessionUser,
        aud: 'authenticated',
        role: 'authenticated',
        email: 'person@example.com',
        app_metadata: { provider: 'email' },
        user_metadata: {},
      },
    });
  }
  if (path === '/logout') return new Response(null, { status: 204 });
  if (path === '/.well-known/jwks.json') return json(200, { keys: [projectKey.publicJwk] });
  return json(404, { msg: `no route ${path}` });
}

/** The session cookie's chunks still holding a value. */
function liveSessionCookies(): string[] {
  return [...jar]
    .filter(([name, value]) => name.startsWith(FIXTURE_AUTH_COOKIE) && value !== '')
    .map(([name]) => name);
}

function press(opts: {
  type?: 'invite' | 'magiclink';
  customer?: string | null;
  next?: string;
  cookie?: string;
}): NextRequest {
  const type = opts.type ?? 'invite';
  const r = signConfirmRecipient(SIGNING_INPUT, {
    type,
    tokenHash: HASH_A,
    userId: USER_A,
    issued: Math.floor(Date.now() / 1000),
    ...(opts.customer === null ? {} : { customerId: opts.customer ?? CUSTOMER }),
  });
  const body = new URLSearchParams({
    token_hash: HASH_A,
    type,
    next: opts.next ?? '/portal',
    r: r!,
    [PRESS_GATE_PASSED_FIELD]: PRESS_GATE_PASSED_VALUE,
  });
  return new NextRequest(`${BASE}/auth/confirm`, {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'sec-fetch-site': 'same-origin',
      origin: 'null',
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
    },
  });
}

/** The pass cookie's Set-Cookie line on the answer, or null. */
function passCookieOf(res: Response): string | null {
  return (
    res.headers.getSetCookie().find((c) => c.startsWith(`${PORTAL_INVITE_PASS_COOKIE}=`)) ?? null
  );
}

beforeAll(async () => {
  projectKey = await makeSigningKey('fixture-key-1');
});

beforeEach(() => {
  jar = new Map();
  writes.length = 0;
  deferred.length = 0;
  requests = [];
  sessionUser = USER_A;
  firstOfTwo = false;
  vi.clearAllMocks();
  vi.stubGlobal('fetch', authServer);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('POST /auth/confirm leaves a pass for a pressed portal invitation (S84)', () => {
  it('a pressed portal invite lands on /portal with a pass for the link\'s account and customer, in an HttpOnly cookie and not in the address', async () => {
    const res = await POST(press({}));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${BASE}/portal`);
    const line = passCookieOf(res)!;
    expect(line).toBeTruthy();
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=lax/i);
    expect(line).toMatch(/Path=\/portal(;|$)/);
    expect(line).toMatch(/Max-Age=900/);
    expect(line).toMatch(/Secure/i);
    const value = decodeURIComponent(line.split(';')[0]!.slice(PORTAL_INVITE_PASS_COOKIE.length + 1));
    expect(verifyPortalInvitePass(value)).toMatchObject({
      status: 'valid',
      userId: USER_A,
      customerId: CUSTOMER,
    });
    // Nothing of the pass in any address.
    expect(res.headers.get('location')).not.toContain(value);
  });

  it('an existing account\'s magic link leaves one too', async () => {
    const res = await POST(press({ type: 'magiclink' }));
    expect(res.headers.get('location')).toBe(`${BASE}/portal`);
    expect(passCookieOf(res)).toBeTruthy();
  });

  it('a link sent before this change (no customer in r) lands on /portal with no pass', async () => {
    const res = await POST(press({ customer: null }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${BASE}/portal`);
    expect(passCookieOf(res)).toBeNull();
  });

  it('no pass is added for any other landing', async () => {
    for (const next of ['/reset/complete', '/dashboard', '/portal/x']) {
      const res = await POST(press({ next }));
      expect(res.status, next).toBe(303);
      expect(res.headers.get('location'), next).not.toBe(`${BASE}/portal`);
      expect(passCookieOf(res), next).toBeNull();
    }
  });

  it('no pass is added when the session is not the link\'s account, and none is signed in', async () => {
    sessionUser = USER_B;
    const res = await POST(press({}));
    expect(res.status).toBe(200);
    expect(passCookieOf(res)).toBeNull();
    expect(liveSessionCookies()).toEqual([]);
  });

  it('a press that leaves no pass clears one an earlier press left', async () => {
    const res = await POST(
      press({ customer: null, cookie: `${PORTAL_INVITE_PASS_COOKIE}=an-earlier-pass` }),
    );
    const line = passCookieOf(res)!;
    expect(line).toMatch(/Max-Age=0/);
    expect(line).toMatch(/Path=\/portal(;|$)/);
  });

  it('a failed press (the token is not good) leaves no pass', async () => {
    firstOfTwo = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.endsWith('/verify')) {
        return new Response(JSON.stringify({ msg: 'expired', code: 'otp_expired' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      return authServer(input, init);
    });
    const res = await POST(press({}));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('/signin');
    expect(passCookieOf(res)).toBeNull();
  });
});
