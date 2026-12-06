// @vitest-environment node
import type { IncomingHttpHeaders } from 'node:http';

import { parseRequestHeaders } from 'next/dist/server/route-modules/app-page/parse-request-headers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NextRequest } from 'next/server';

/**
 * Docket B17, step 1: the proxy sends the stricter Content Security Policy as
 * REPORT-ONLY, on the signed-in routes only, and Next.js puts the same nonce
 * on the page's scripts. Pinned here:
 *   1. a signed-in request to /dashboard, /platform or /onboarding gets
 *      Content-Security-Policy-Report-Only and Reporting-Endpoints on the
 *      response, and no other route in the proxy's matcher does (the sign-in,
 *      sign-up, reset and invite pages, the portal, a redirect);
 *   2. the proxy never sets the ENFORCED Content-Security-Policy: that stays
 *      next.config.ts's static header (src/test/security-headers.test.ts);
 *   3. the nonce in the response's report-only header is the one Next.js
 *      takes from the request the proxy hands to the render (Next's own
 *      parseRequestHeaders, the function its page renderer calls), and the
 *      x-nonce header carries the same one;
 *   4. a Content-Security-Policy request header a client sends is dropped on
 *      those routes, since Next would read it before the report-only one;
 *   5. the public routes never reach the proxy at all (its matcher);
 *   6. only a page document gets it: a client-side navigation, a prefetch or
 *      a Server Action (a fetch the router makes) is answered as before.
 */

const getClaims = vi.fn();
const getUser = vi.fn();

vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getClaims, getUser } }),
}));

vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://test.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon-key',
  },
}));

import { config as proxyConfig } from '@/proxy';

import { updateSession } from './middleware';

const BASE = 'https://app.example.com';
const USER_ID = '11111111-1111-1111-1111-111111111111';

function req(path: string, headers?: Record<string, string>): NextRequest {
  return new NextRequest(`${BASE}${path}`, { headers });
}

function signedIn() {
  getClaims.mockResolvedValue({
    data: {
      claims: { sub: USER_ID, email: 'user@example.com', aal: 'aal1', role: 'authenticated' },
      header: { alg: 'ES256', typ: 'JWT', kid: 'test-kid' },
      signature: new Uint8Array(),
    },
    error: null,
  });
}

function signedOut() {
  getClaims.mockResolvedValue({ data: null, error: null });
  getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthSessionMissingError' } });
}

/**
 * The request headers NextResponse.next() hands to the render, as Next's
 * server reads them: x-middleware-override-headers lists every name the
 * render gets, each value in x-middleware-request-<name>.
 */
function forwarded(res: Response): IncomingHttpHeaders {
  const names = (res.headers.get('x-middleware-override-headers') ?? '').split(',').filter(Boolean);
  const out: IncomingHttpHeaders = {};
  for (const name of names) {
    const value = res.headers.get(`x-middleware-request-${name}`);
    if (value !== null) out[name] = value;
  }
  return out;
}

function nonceIn(policy: string | null): string | undefined {
  return policy?.match(/'nonce-([^']+)'/)?.[1];
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the report-only candidate on the signed-in routes', () => {
  it.each(['/dashboard', '/dashboard/inventory/3f2c9a8e-0000-4000-8000-000000000000?q=x', '/platform/security', '/onboarding'])(
    '%s: report-only header and Reporting-Endpoints, never an enforced one',
    async (path) => {
      signedIn();
      const res = await updateSession(req(path));
      expect(res.status).toBe(200);
      const policy = res.headers.get('Content-Security-Policy-Report-Only');
      expect(policy).toBeTruthy();
      expect(policy).toContain("'strict-dynamic'");
      expect(policy).not.toContain("'unsafe-inline' 'unsafe-eval'");
      expect(policy).toContain('report-uri /api/csp-report');
      expect(res.headers.get('Reporting-Endpoints')).toBe('csp-report-only="/api/csp-report"');
      // The enforced policy is next.config.ts's alone.
      expect(res.headers.get('Content-Security-Policy')).toBeNull();
    },
  );

  it("the nonce in the response header is the one Next.js takes from the render's request, and x-nonce's", async () => {
    signedIn();
    const res = await updateSession(req('/dashboard/orders'));
    const responseNonce = nonceIn(res.headers.get('Content-Security-Policy-Report-Only'));
    expect(responseNonce).toMatch(/^[A-Za-z0-9+/]{22}$/);

    const headers = forwarded(res);
    // The same policy, word for word, on the request the page renders from.
    expect(headers['content-security-policy-report-only']).toBe(
      res.headers.get('Content-Security-Policy-Report-Only'),
    );
    // Next.js's own reading of that request (what its app-page renderer
    // calls before it writes the page's scripts).
    const parsed = parseRequestHeaders(headers, { isRoutePPREnabled: false, previewModeId: undefined });
    expect(parsed.nonce).toBe(responseNonce);
    expect(headers['x-nonce']).toBe(responseNonce);
  });

  it('B17 step 2: the header is the stricter policy word for word (the first-paint hashes in script-src), nonce aside', async () => {
    signedIn();
    const res = await updateSession(req('/dashboard/orders'));
    const header = res.headers.get('Content-Security-Policy-Report-Only')!;
    const nonce = nonceIn(header)!;
    // This test runs outside a production build (NODE_ENV test), so
    // script-src has 'unsafe-eval' as development does; the production text
    // is pinned in lib/security/csp.test.ts.
    expect(header.replace(`'nonce-${nonce}'`, "'nonce-<n>'")).toBe(
      [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "img-src 'self' data: blob: https://test.supabase.co https://images.unsplash.com https://avatars.githubusercontent.com https://q.stripe.com https://www.googletagmanager.com https://tile.openstreetmap.org https://api.maptiler.com https://books.google.com https://books.googleusercontent.com https://covers.openlibrary.org https://archive.org https://*.archive.org https://www.loc.gov https://tile.loc.gov",
        "media-src 'self' blob: data: https://test.supabase.co",
        "font-src 'self' data:",
        "style-src 'self' 'unsafe-inline'",
        "script-src 'self' 'nonce-<n>' 'sha256-zYkgG8HbLY7a9PKdKIwxQEkyEE6g9VzJwBoMkktZSV4=' 'sha256-Lc6CZObrw3TLMUOB1FMO9ujFUNEhv8eSCqYQl0zXzAo=' 'sha256-8qTsECUjqSHubefWD8IkBCgAcc8NrnRQejn+SBSEkKM=' 'strict-dynamic' 'unsafe-eval' https://js.stripe.com https://*.vercel-scripts.com https://va.vercel-scripts.com",
        "connect-src 'self' https://test.supabase.co wss://test.supabase.co https://api.resend.com https://api.stripe.com https://*.vercel-insights.com https://generativelanguage.googleapis.com https://tile.openstreetmap.org https://api.maptiler.com",
        "frame-src 'self' https://js.stripe.com",
        "worker-src 'self' blob:",
        'report-uri /api/csp-report',
        'report-to csp-report-only',
      ].join('; '),
    );
  });

  it('a new nonce for every request', async () => {
    signedIn();
    const a = nonceIn((await updateSession(req('/dashboard'))).headers.get('Content-Security-Policy-Report-Only'));
    const b = nonceIn((await updateSession(req('/dashboard'))).headers.get('Content-Security-Policy-Report-Only'));
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it("drops a client's Content-Security-Policy request header, so Next reads the proxy's nonce", async () => {
    signedIn();
    const res = await updateSession(
      req('/dashboard', {
        'content-security-policy': "script-src 'nonce-attackerchosen'",
        'content-security-policy-report-only': "script-src 'nonce-alsochosen'",
      }),
    );
    const headers = forwarded(res);
    expect(headers['content-security-policy']).toBeUndefined();
    const parsed = parseRequestHeaders(headers, { isRoutePPREnabled: false, previewModeId: undefined });
    expect(parsed.nonce).toBe(nonceIn(res.headers.get('Content-Security-Policy-Report-Only')));
    expect(parsed.nonce).not.toBe('attackerchosen');
    expect(parsed.nonce).not.toBe('alsochosen');
  });
});

describe('documents only: a fetch the router makes is answered as before', () => {
  it.each([
    ['a client-side navigation', { rsc: '1' }],
    ['a prefetch', { rsc: '1', 'next-router-prefetch': '1' }],
    ['a Server Action', { 'next-action': 'abc123' }],
  ])('%s to a signed-in route gets no report-only header and no policy on its render', async (_label, headers) => {
    signedIn();
    const res = await updateSession(req('/dashboard/inventory', headers));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy-Report-Only')).toBeNull();
    expect(res.headers.get('Reporting-Endpoints')).toBeNull();
    expect(forwarded(res)['content-security-policy-report-only']).toBeUndefined();
    // x-nonce is still forwarded, as it was before this change.
    expect(forwarded(res)['x-nonce']).toBeTruthy();
  });
});

describe('no new header anywhere else the proxy runs', () => {
  it.each(['/signin', '/signup', '/reset', '/reset/complete', '/invite/abc', '/portal', '/portal/orders'])(
    '%s signed out',
    async (path) => {
      signedOut();
      const res = await updateSession(req(path));
      expect(res.headers.get('Content-Security-Policy-Report-Only')).toBeNull();
      expect(res.headers.get('Reporting-Endpoints')).toBeNull();
      expect(forwarded(res)['content-security-policy-report-only']).toBeUndefined();
    },
  );

  it.each(['/signin/mfa', '/reset', '/reset/complete', '/invite/abc', '/portal'])(
    '%s signed in (pages reachable with a session that are not the signed-in routes)',
    async (path) => {
      signedIn();
      const res = await updateSession(req(path));
      expect(res.headers.get('Content-Security-Policy-Report-Only')).toBeNull();
      expect(res.headers.get('Reporting-Endpoints')).toBeNull();
    },
  );

  it('a signed-out request to a signed-in route is redirected with no new header', async () => {
    signedOut();
    const res = await updateSession(req('/dashboard/inventory'));
    expect(res.status).toBe(307);
    expect(res.headers.get('Content-Security-Policy-Report-Only')).toBeNull();
    expect(res.headers.get('Reporting-Endpoints')).toBeNull();
  });

  it('a signed-in request to a sign-in page is redirected with no new header', async () => {
    signedIn();
    const res = await updateSession(req('/signin'));
    expect(res.status).toBe(307);
    expect(res.headers.get('Content-Security-Policy-Report-Only')).toBeNull();
  });
});

describe("the public routes never reach the proxy (src/proxy.ts's matcher)", () => {
  /** A matcher entry as Next compiles it, for the plain `/x` and `/x/:path*` forms the proxy uses. */
  function compiled(source: string): RegExp {
    expect(source).toMatch(/^(\/[a-z-]+)+(\/:path\*)?$/);
    const base = source.replace(/\/:path\*$/, '');
    return source.endsWith('/:path*') ? new RegExp(`^${base}(?:/.*)?$`) : new RegExp(`^${base}$`);
  }

  it.each([
    '/',
    '/pricing',
    '/security',
    '/glass-site',
    '/p/items/abc',
    '/r/abc',
    '/r/track',
    '/r/confirm',
    '/orders/sign/abc',
    '/m/abc',
    '/i/abc',
    '/returns/request/abc',
    '/unsubscribe',
    '/sign-in-alert',
    '/auth/confirm',
    '/auth/callback',
    '/api/csp-report',
  ])('%s', (path) => {
    const matchers = proxyConfig.matcher.map(compiled);
    expect(matchers.some((m) => m.test(path)), path).toBe(false);
  });
});
