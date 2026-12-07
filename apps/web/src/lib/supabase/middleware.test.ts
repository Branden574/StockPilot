// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NextRequest } from 'next/server';

// updateSession() is the security spine of the app: every /dashboard,
// /platform and /onboarding request rides the identity it establishes.
// Contract pinned here (trust chain cited by lib/auth/platform-admin.ts +
// lib/auth/session.ts):
//   1. FAST PATH — auth.getClaims() verifies the session JWT locally
//      (asymmetric ES256 + JWKS); on success the x-stockpilot-user-id /
//      x-stockpilot-user-email headers are forwarded WITHOUT any
//      auth.getUser() network round trip.
//   2. SLOW PATH — when getClaims() can't establish identity (no session,
//      expired-and-unrefreshable, JWKS hiccup, malformed cookie/throw), the
//      middleware falls back to exactly the old auth.getUser() flow.
//   3. Identity headers are DELETED unless verification succeeded — a
//      client-supplied (forged) header can never survive the proxy.
//   4. Cookie writes issued by the auth client (token refresh) always land
//      on the outgoing response — pass-through AND redirect alike.
//   5. AUTH_ROUTES redirect behavior is unchanged, including the
//      /signin/mfa and /reset exemptions.

interface TestCookie {
  name: string;
  value: string;
  options?: Record<string, unknown>;
}

interface CookieAdapter {
  getAll: () => { name: string; value: string }[];
  setAll: (cookies: TestCookie[]) => void;
}

const getClaims = vi.fn();
const getUser = vi.fn();
// Captured per updateSession() call so tests can simulate the auth client
// writing refreshed cookies through the middleware's setAll plumbing.
let cookieAdapter: CookieAdapter | null = null;
let clientGlobal: { fetch?: typeof fetch } | undefined;

vi.mock('@supabase/ssr', () => ({
  createServerClient: (
    _url: unknown,
    _key: unknown,
    opts: { cookies: CookieAdapter; global?: { fetch?: typeof fetch } },
  ) => {
    cookieAdapter = opts.cookies;
    clientGlobal = opts.global;
    return { auth: { getClaims, getUser } };
  },
}));

vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://test.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon-key',
  },
}));

import {
  isAuthPagePath,
  RETURN_PATH_HEADER,
  SESSION_HEADER_USER_EMAIL,
  SESSION_HEADER_USER_ID,
  updateSession,
} from './middleware';

const BASE = 'https://app.example.com';
const USER_ID = '11111111-1111-1111-1111-111111111111';
const USER_EMAIL = 'user@example.com';

function req(path: string, headers?: Record<string, string>): NextRequest {
  return new NextRequest(`${BASE}${path}`, { headers });
}

/** Headers NextResponse.next() forwards to the render, by convention
 *  encoded as x-middleware-request-<name> on the response. */
function forwardedHeader(res: Response, name: string): string | null {
  return res.headers.get(`x-middleware-request-${name}`);
}

function mockSignedInClaims() {
  getClaims.mockResolvedValue({
    data: {
      claims: { sub: USER_ID, email: USER_EMAIL, aal: 'aal1', role: 'authenticated' },
      header: { alg: 'ES256', typ: 'JWT', kid: 'test-kid' },
      signature: new Uint8Array(),
    },
    error: null,
  });
}

function mockSignedOut() {
  // No session at all: getClaims resolves data:null/error:null and the
  // getUser fallback resolves user:null (both without a network call).
  getClaims.mockResolvedValue({ data: null, error: null });
  getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthSessionMissingError' } });
}

beforeEach(() => {
  vi.clearAllMocks();
  cookieAdapter = null;
});

describe('updateSession — the browser agent on a refresh', () => {
  it("carries the request's agent to Auth only, so a refresh keeps the session's label", async () => {
    mockSignedInClaims();
    const calls: Array<{ url: string; agent: string | null }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), agent: new Headers(init?.headers).get('user-agent') });
        return new Response('{}', { status: 200 });
      }),
    );
    await updateSession(req('/dashboard', { 'user-agent': 'Mozilla/5.0 Chrome/142.0.0.0' }));
    await clientGlobal!.fetch!('https://test.supabase.co/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
    });
    await clientGlobal!.fetch!('https://test.supabase.co/rest/v1/items');
    vi.unstubAllGlobals();
    expect(calls.map((c) => c.agent)).toEqual(['Mozilla/5.0 Chrome/142.0.0.0', null]);
  });

  it('sends nothing extra when the request has no usable agent', async () => {
    mockSignedInClaims();
    await updateSession(req('/dashboard'));
    expect(clientGlobal?.fetch).toBeUndefined();
  });
});

describe('updateSession — fast path (local getClaims verify)', () => {
  it('forwards identity headers from verified claims WITHOUT calling getUser', async () => {
    mockSignedInClaims();

    const res = await updateSession(req('/dashboard/items?tab=books'));

    expect(res.status).toBe(200);
    expect(forwardedHeader(res, SESSION_HEADER_USER_ID)).toBe(USER_ID);
    expect(forwardedHeader(res, SESSION_HEADER_USER_EMAIL)).toBe(USER_EMAIL);
    expect(forwardedHeader(res, 'x-pathname')).toBe('/dashboard/items');
    // The page to come back to after sign-in, for lib/auth/session.ts.
    expect(forwardedHeader(res, RETURN_PATH_HEADER)).toBe('/dashboard/items?tab=books');
    expect(forwardedHeader(res, 'x-nonce')).toBeTruthy();
    // The whole point of the change: zero GoTrue round trips on the warm path.
    expect(getUser).not.toHaveBeenCalled();
  });

  it('applies token-refresh cookies written during getClaims (near-expiry refresh)', async () => {
    // no-arg getClaims() loads the session via getSession(), which refreshes
    // a near-expiry token and writes new cookies through setAll BEFORE the
    // local verify. Those cookies must land on the outgoing response.
    getClaims.mockImplementation(async () => {
      cookieAdapter?.setAll([{ name: 'sb-test-auth-token', value: 'refreshed', options: {} }]);
      return {
        data: {
          claims: { sub: USER_ID, email: USER_EMAIL },
          header: { alg: 'ES256', typ: 'JWT', kid: 'test-kid' },
          signature: new Uint8Array(),
        },
        error: null,
      };
    });

    const res = await updateSession(req('/dashboard'));

    expect(res.status).toBe(200);
    expect(res.cookies.get('sb-test-auth-token')?.value).toBe('refreshed');
    expect(forwardedHeader(res, SESSION_HEADER_USER_ID)).toBe(USER_ID);
    expect(getUser).not.toHaveBeenCalled();
  });
});

describe('updateSession — slow path (getUser network fallback)', () => {
  it('falls back to getUser when getClaims errors, keeping refresh cookies', async () => {
    getClaims.mockResolvedValue({ data: null, error: { name: 'AuthUnknownError' } });
    getUser.mockImplementation(async () => {
      // Simulate the refresh that getUser's session load performs.
      cookieAdapter?.setAll([{ name: 'sb-test-auth-token', value: 'refreshed', options: {} }]);
      return { data: { user: { id: USER_ID, email: USER_EMAIL } }, error: null };
    });

    const res = await updateSession(req('/dashboard'));

    expect(getUser).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    expect(forwardedHeader(res, SESSION_HEADER_USER_ID)).toBe(USER_ID);
    expect(forwardedHeader(res, SESSION_HEADER_USER_EMAIL)).toBe(USER_EMAIL);
    expect(res.cookies.get('sb-test-auth-token')?.value).toBe('refreshed');
  });

  it('falls back to getUser when getClaims THROWS instead of 500ing', async () => {
    // getClaims rethrows non-Auth errors (e.g. WebCrypto failures on a
    // garbage JWK). The middleware must trap that and let getUser decide.
    getClaims.mockRejectedValue(new TypeError('malformed key data'));
    getUser.mockResolvedValue({ data: { user: { id: USER_ID, email: USER_EMAIL } }, error: null });

    const res = await updateSession(req('/dashboard'));

    expect(res.status).toBe(200);
    expect(forwardedHeader(res, SESSION_HEADER_USER_ID)).toBe(USER_ID);
  });
});

describe('updateSession — signed-out gating', () => {
  it('redirects protected paths to /signin with the redirect param', async () => {
    mockSignedOut();

    const res = await updateSession(req('/dashboard/items?tab=books'));

    expect(res.status).toBe(307);
    // nextUrl.clone() keeps the original query alongside the redirect param —
    // longstanding behavior, pinned as-is.
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin + location.pathname).toBe(`${BASE}/signin`);
    expect(location.searchParams.get('redirect')).toBe('/dashboard/items?tab=books');
  });

  it('carries auth-client cookie writes onto the redirect response', async () => {
    // An expired session whose refresh FAILS: the client clears its cookies
    // via setAll; those deletions must ride the redirect.
    getClaims.mockImplementation(async () => {
      cookieAdapter?.setAll([{ name: 'sb-test-auth-token', value: '', options: {} }]);
      return { data: null, error: { name: 'AuthApiError' } };
    });
    getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthApiError' } });

    const res = await updateSession(req('/platform'));

    expect(res.status).toBe(307);
    expect(res.cookies.get('sb-test-auth-token')?.value).toBe('');
  });

  it('DELETES forged identity headers on non-protected matched routes', async () => {
    mockSignedOut();

    const res = await updateSession(
      req('/invite/abc123', {
        [SESSION_HEADER_USER_ID]: 'attacker-id',
        [SESSION_HEADER_USER_EMAIL]: 'admin@stockpilotusa.com',
      }),
    );

    // Passes through (not a protected prefix) but the forged identity is gone.
    expect(res.status).toBe(200);
    expect(forwardedHeader(res, SESSION_HEADER_USER_ID)).toBeNull();
    expect(forwardedHeader(res, SESSION_HEADER_USER_EMAIL)).toBeNull();
    const overridden = res.headers.get('x-middleware-override-headers') ?? '';
    expect(overridden).not.toContain(SESSION_HEADER_USER_ID);
    expect(overridden).not.toContain(SESSION_HEADER_USER_EMAIL);
  });

  it('replaces a client-sent return path with the real one', async () => {
    mockSignedOut();

    const res = await updateSession(
      req('/invite/abc123?x=1', { [RETURN_PATH_HEADER]: '/dashboard/team' }),
    );

    expect(res.status).toBe(200);
    expect(forwardedHeader(res, RETURN_PATH_HEADER)).toBe('/invite/abc123?x=1');
  });

  it('lets anonymous users reach auth routes untouched', async () => {
    mockSignedOut();

    const res = await updateSession(req('/signin'));

    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(forwardedHeader(res, SESSION_HEADER_USER_ID)).toBeNull();
  });
});

describe('updateSession — signed-in AUTH_ROUTES behavior (unchanged)', () => {
  it('bounces a signed-in user from /signin to /dashboard', async () => {
    mockSignedInClaims();

    const res = await updateSession(req('/signin?redirect=%2Fdashboard%2Fitems'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`${BASE}/dashboard`);
  });

  it('keeps /signin/mfa reachable while signed in (AAL1 challenge page)', async () => {
    mockSignedInClaims();

    const res = await updateSession(req('/signin/mfa'));

    expect(res.status).toBe(200);
    expect(forwardedHeader(res, SESSION_HEADER_USER_ID)).toBe(USER_ID);
  });

  it('keeps the whole /reset tree reachable while signed in', async () => {
    mockSignedInClaims();

    for (const path of ['/reset', '/reset/complete', '/reset?error=link_expired']) {
      const res = await updateSession(req(path));
      expect(res.status, path).toBe(200);
    }
  });
});

// A Server Action is a fetch() POST to the page's own URL with a Next-Action
// header. Before this, a signed-out action got the 307 above: the browser
// followed it itself, Next.js handed the action to the page that owns it,
// this proxy bounced that request too, and the browser got `{}` back, which
// the action client turns into "An unexpected response was received from the
// server." (a generic error on the page instead of sign-in).
function actionReq(path: string, headers?: Record<string, string>): NextRequest {
  return new NextRequest(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'next-action': '7f0a1b2c3d',
      'content-type': 'text/plain;charset=UTF-8',
      ...headers,
    },
    body: '[]',
  });
}

/** The redirect a Server Action answer carries, as Next's action client reads it. */
function actionRedirect(res: Response): { url: URL; type: string | undefined } | null {
  const header = res.headers.get('x-action-redirect');
  if (!header) return null;
  const [location, type] = header.split(';');
  return { url: new URL(location ?? '', BASE), type };
}

describe('updateSession — a Server Action sent while signed out', () => {
  it('answers with the redirect the action client follows, carrying the return path', async () => {
    mockSignedOut();

    const res = await updateSession(actionReq('/dashboard/items?tab=books'));

    // Not an HTTP redirect the browser would follow by itself.
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    const redirect = actionRedirect(res);
    expect(redirect?.url.pathname).toBe('/signin');
    // The same return path a signed-out page load gets.
    expect(redirect?.url.searchParams.get('redirect')).toBe('/dashboard/items?tab=books');
    // Same-origin and relative, so the router treats it as its own page.
    expect(res.headers.get('x-action-redirect')?.startsWith('/signin?')).toBe(true);
    expect(redirect?.type).toBe('push');
  });

  it('keeps a ; in the page query from cutting that redirect short (the client splits on ;)', async () => {
    mockSignedOut();

    const res = await updateSession(actionReq('/dashboard/items?q=a;b'));

    expect(res.headers.get('x-action-redirect')?.split(';')).toHaveLength(2);
    expect(actionRedirect(res)?.url.searchParams.get('redirect')).toBe('/dashboard/items?q=a;b');
  });

  it('carries the cookie deletions of a failed refresh on that answer', async () => {
    getClaims.mockImplementation(async () => {
      cookieAdapter?.setAll([{ name: 'sb-test-auth-token', value: '', options: {} }]);
      return { data: null, error: { name: 'AuthApiError' } };
    });
    getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthApiError' } });

    const res = await updateSession(actionReq('/platform/orgs'));

    expect(actionRedirect(res)?.url.searchParams.get('redirect')).toBe('/platform/orgs');
    expect(res.cookies.get('sb-test-auth-token')?.value).toBe('');
  });

  it('sends a signed-in action on a sign-in page to /dashboard the same way', async () => {
    // Signed in from another tab, then Sign in pressed here: signInAction is
    // posted to /signin, which bounces a signed-in visitor.
    mockSignedInClaims();

    const res = await updateSession(actionReq('/signin?redirect=%2Fdashboard%2Fitems'));

    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('x-action-redirect')).toBe('/dashboard;push');
  });

  it('gives a form posted without JavaScript a 303, so the browser loads sign-in instead of posting to it', async () => {
    mockSignedOut();

    const res = await updateSession(
      new NextRequest(`${BASE}/dashboard/bundles`, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=x' },
        body: '--x--',
      }),
    );

    expect(res.status).toBe(303);
    expect(res.headers.get('x-action-redirect')).toBeNull();
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.pathname).toBe('/signin');
    expect(location.searchParams.get('redirect')).toBe('/dashboard/bundles');
  });

  it('lets a signed-in Server Action through untouched', async () => {
    mockSignedInClaims();

    const res = await updateSession(actionReq('/dashboard/items'));

    expect(res.status).toBe(200);
    expect(res.headers.get('x-action-redirect')).toBeNull();
    expect(forwardedHeader(res, SESSION_HEADER_USER_ID)).toBe(USER_ID);
    expect(forwardedHeader(res, RETURN_PATH_HEADER)).toBe('/dashboard/items');
  });
});

describe('isAuthPagePath', () => {
  it('names the sign-in, sign-up and reset pages, with or without a query', () => {
    for (const path of [
      '/signin',
      '/signin?redirect=%2Fdashboard',
      '/signin/mfa',
      '/signup',
      '/reset/complete',
    ]) {
      expect(isAuthPagePath(path), path).toBe(true);
    }
    for (const path of [
      '/dashboard',
      '/dashboard/signin',
      '/signing',
      '/invite/abc',
      '/onboarding',
    ]) {
      expect(isAuthPagePath(path), path).toBe(false);
    }
  });
});

// The answer above follows Next.js's own protocol for a redirect from a
// Server Action, which is internal to Next.js. Pinned against the installed
// version, so an upgrade that changes it fails here instead of in the field.
describe('the Server Action redirect protocol of the installed Next.js', () => {
  const nodeRequire = createRequire(import.meta.url);
  const read = (file: string) => readFileSync(nodeRequire.resolve(`next/dist/${file}`), 'utf8');

  it('the browser client follows x-action-redirect on a response with no Flight body', () => {
    const client = read('client/components/router-reducer/reducers/server-action-reducer.js');
    expect(client).toContain("res.headers.get('x-action-redirect')");
    expect(client).toContain("redirectHeader?.split(';')");
    expect(client).toContain("case 'push':");
    // Only a response with neither Flight data nor a redirect is an error.
    expect(client).toContain('if (!isRscResponse && !redirectLocation) {');
    // The action's promise is rejected with a redirect the router already handled.
    expect(client).toContain('redirectError.handled = true;');
  });

  it('the server answers its own redirect() in a fetch action the same way', () => {
    const server = read('server/app-render/action-handler.js');
    expect(server).toContain(
      "res.setHeader('x-action-redirect', `${redirectUrl};${redirectType}`);",
    );
    expect(server).toMatch(
      /if \(isFetchAction\) \{\s*\/\/ Fetch actions communicate redirects through `x-action-redirect`[\s\S]{0,200}res\.statusCode = 200;/,
    );
  });

  it('a fetch action is a POST with the next-action header', () => {
    expect(read('client/components/app-router-headers.js')).toContain(
      "const ACTION_HEADER = 'next-action';",
    );
    expect(read('server/lib/server-action-request-meta.js')).toContain(
      "const isFetchAction = Boolean(actionId !== undefined && typeof actionId === 'string' && req.method === 'POST');",
    );
  });
});
