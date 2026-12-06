import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import {
  CSP_REPORTING_ENDPOINTS,
  isReportOnlyCspPath,
  newCspNonce,
  reportOnlyPolicyFor,
  supabaseOrigins,
} from '@/lib/security/csp';
import { forwardableUserAgent, forwardingAuthFetch } from '@/lib/supabase/forwarded-user-agent';
import { applyRememberSession, REMEMBER_SESSION_COOKIE } from '@/lib/supabase/session-cookies';

import type { Database } from '@stockpilot/core';

interface CookieToSet {
  name: string;
  value: string;
  options?: CookieOptions;
}

const PROTECTED_PREFIXES = ['/dashboard', '/platform', '/onboarding'];
const AUTH_ROUTES = ['/signin', '/signup', '/reset'];

/**
 * The report-only candidate policy for one nonce (lib/security/csp.ts), worked
 * out once per instance: a signed-in request adds one string join. Built on
 * first use, so a test's env mock is in place by then.
 */
let reportOnlyPolicyCache: ((nonce: string) => string) | null = null;
function reportOnlyPolicyWith(nonce: string): string {
  reportOnlyPolicyCache ??= reportOnlyPolicyFor(
    supabaseOrigins(env.NEXT_PUBLIC_SUPABASE_URL),
    process.env.NODE_ENV === 'production',
  );
  return reportOnlyPolicyCache(nonce);
}

/** Header keys forwarded from middleware to the page render. */
export const SESSION_HEADER_USER_ID = 'x-stockpilot-user-id';
export const SESSION_HEADER_USER_EMAIL = 'x-stockpilot-user-email';
/**
 * The path and query this request was for: where sign-in sends the person
 * back to. lib/auth/session.ts reads it when it sends a request with no
 * session to /signin, so that redirect carries `?redirect=` like the one below.
 * Set on every route in the matcher (a client's own value never survives
 * there); anywhere else it is the client's, which is why session.ts passes it
 * through safeRedirectPath.
 */
export const RETURN_PATH_HEADER = 'x-stockpilot-return-path';

/** Pages a return path never points at (it would nest one sign-in in another). */
export function isAuthPagePath(path: string): boolean {
  return AUTH_ROUTES.some(
    (p) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`),
  );
}

/**
 * Next.js's own test for a Server Action sent by the browser's router
 * (next/dist/server/lib/server-action-request-meta.js): a POST that carries
 * the `Next-Action` header.
 */
function isFetchServerAction(request: NextRequest): boolean {
  return request.method === 'POST' && request.headers.get('next-action') !== null;
}

/**
 * Send this request to `url` in the form its sender can follow.
 *
 * A SERVER ACTION is a fetch() POST to the page's own URL. Answered with an
 * HTTP redirect, the browser follows it by itself: the POST, its body and its
 * Next-Action header go to the new URL, Next.js hands the action on to the
 * page that owns it, this proxy bounces that request too, and Next answers
 * `{}` (createForwardedActionResponse in next/dist/server/app-render/
 * action-handler.js). The action client then throws "An unexpected response
 * was received from the server." and the page shows a generic error instead
 * of sign-in. Next.js answers its own redirect() in an action with a 200 and
 * `x-action-redirect: <url>;<push|replace>` (same file); the router then goes
 * to that URL and rejects the action's promise with a redirect it has already
 * handled (server-action-reducer.js). This answers the same way, with the push
 * Next uses for a redirect() inside an action. No Location header, or the
 * browser would follow it again.
 *
 * ANY OTHER NON-GET (a form posted before the page's JavaScript loaded) gets a
 * 303, so the browser GETs the new URL. A 307 makes it post the same form to
 * the sign-in page.
 */
function redirectTo(request: NextRequest, url: NextRequest['nextUrl']): NextResponse {
  if (isFetchServerAction(request)) {
    return new NextResponse(null, {
      status: 200,
      headers: { 'x-action-redirect': `${url.pathname}${url.search};push` },
    });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return NextResponse.redirect(url, 303);
  return NextResponse.redirect(url);
}

/**
 * Refreshes the Supabase session on every request and gates protected routes.
 * After CRYPTOGRAPHICALLY verifying the session (auth.getClaims() local ES256
 * verify on the warm path, auth.getUser() network verify as the fallback),
 * exposes the user id + email as request headers so server components can
 * trust them without making a second round trip to the Auth API.
 *
 * TRUST CHAIN (cited by src/lib/auth/platform-admin.ts + src/lib/auth/session.ts
 * — keep those comments in sync): the identity headers are set ONLY after one
 * of the two verification paths above succeeds, and are unconditionally
 * DELETED otherwise, so a client-supplied header can never survive ON THE
 * ROUTES IN THE PROXY MATCHER (src/proxy.ts). Everywhere else this function
 * never runs and the header is whatever the client sent, which is why
 * session.ts uses it only once the request's own session agrees with it.
 */
export async function updateSession(request: NextRequest) {
  // Track any cookies the supabase client wants to set (token refreshes).
  const pendingCookies: CookieToSet[] = [];
  const rememberSession = request.cookies.get(REMEMBER_SESSION_COOKIE)?.value !== '0';

  const supabase = createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      // A refresh the server makes for the browser's request keeps the
      // browser's agent on the session (Active sessions' label), Auth only.
      global: (() => {
        const userAgent = forwardableUserAgent(request.headers.get('user-agent'));
        return userAgent
          ? {
              fetch: forwardingAuthFetch(
                userAgent,
                `${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/`,
                fetch,
                reportError,
              ),
            }
          : {};
      })(),
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: CookieToSet[]) {
          cookiesToSet.forEach(({ name, value, options }) => {
            // Mirror onto the request so subsequent reads in the same call
            // see the fresh values.
            request.cookies.set(name, value);
            pendingCookies.push({
              name,
              value,
              options: applyRememberSession(options, rememberSession),
            });
          });
        },
      },
    },
  );

  // ── Session verification: local-first, network only when needed ────
  //
  // FAST PATH — auth.getClaims() (cold-start perf plan item 1): verifies the
  // session JWT LOCALLY with WebCrypto against the project's asymmetric ES256
  // signing key (JWKS fetched from /auth/v1/.well-known/jwks.json and held in
  // a module-GLOBAL cache shared by every per-request client in this runtime,
  // 10-min TTL — see GLOBAL_JWKS in @supabase/auth-js). This removes the
  // per-request GoTrue round trip (~40-150ms of TTFB) that getUser() paid.
  //
  // Token REFRESH still works: no-arg getClaims() loads the session via
  // getSession(), which refreshes an expired/near-expiry (≤90s) access token
  // over the network first — the "returning after >1h idle" user gets fresh
  // cookies through the same setAll plumbing above, THEN a local verify.
  // On an HS256 token or missing WebCrypto, getClaims() itself falls back to
  // a getUser() network verify, so local dev (HS256) keeps working unchanged.
  //
  // SECURITY — revocation semantics: a locally-verified token is accepted
  // until exp even if the session was revoked server-side. This matches the
  // enforcement level of the actual data boundary: Postgres RLS also accepts
  // any validly-signed unexpired JWT without consulting GoTrue. Revocation UX
  // is handled by the device-eviction broadcast (sign-out/password-reset fire
  // it; listeners sign out in ~1s). Every stronger-than-RLS gate (platform
  // admin, AAL2, step-up) makes its OWN live auth calls — see
  // src/lib/auth/platform-admin.ts.
  //
  // SLOW PATH — when the fast path can't establish identity (no session,
  // failed refresh, JWKS fetch hiccup, malformed cookie), fall back to
  // exactly the pre-getClaims behavior: one auth.getUser() network round
  // trip. With no session at all this returns immediately without a network
  // call, so anonymous requests don't regress.
  let userId: string | null = null;
  let userEmail: string | null = null;

  try {
    const { data: claimsData } = await supabase.auth.getClaims();
    if (claimsData?.claims.sub) {
      userId = claimsData.claims.sub;
      userEmail = claimsData.claims.email ?? null;
    }
  } catch {
    // getClaims() rethrows non-Auth errors (e.g. WebCrypto import failures on
    // a garbage JWK). Never 500 the whole request over that — let the slow
    // path give the authoritative answer.
  }

  if (userId === null) {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) {
      userId = user.id;
      userEmail = user.email ?? null;
    }
  }

  const { pathname, search } = request.nextUrl;
  const isProtected = PROTECTED_PREFIXES.some((p) => pathname.startsWith(p));
  // /signin/mfa is intentionally reachable WHILE signed in at AAL1 — that's
  // the whole point of the challenge page. Treating it as a generic auth
  // route caused a redirect loop with the dashboard layout's MFA gate.
  //
  // ALL of /reset is similarly reachable while signed in:
  //   - /reset/complete: the recovery flow establishes a real session
  //     BEFORE the user lands on the form (verifyOtp in /auth/confirm),
  //     so updateUser({ password }) can authenticate as them. Bouncing
  //     them to /dashboard before they pick a new password breaks the
  //     whole reset flow.
  //   - /reset itself: /auth/confirm redirects expired/used links to
  //     /reset?error=link_expired. When the clicker already had a
  //     session, the old rule bounced that to /dashboard — the user saw
  //     "clicked the email and it just signed me back in" with no
  //     explanation (owner-reported 2026-07-02). A signed-in user
  //     requesting a reset link is harmless, so exempt the whole tree.
  const isAuthRoute =
    AUTH_ROUTES.some((p) => pathname.startsWith(p)) &&
    pathname !== '/signin/mfa' &&
    !pathname.startsWith('/signin/mfa/') &&
    pathname !== '/reset' &&
    !pathname.startsWith('/reset/');

  if (isProtected && !userId) {
    const url = request.nextUrl.clone();
    url.pathname = '/signin';
    url.searchParams.set('redirect', `${pathname}${search}`);
    const redirectRes = redirectTo(request, url);
    pendingCookies.forEach(({ name, value, options }) =>
      redirectRes.cookies.set(name, value, options),
    );
    return redirectRes;
  }

  if (isAuthRoute && userId) {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    url.search = '';
    const redirectRes = redirectTo(request, url);
    pendingCookies.forEach(({ name, value, options }) =>
      redirectRes.cookies.set(name, value, options),
    );
    return redirectRes;
  }

  // Forward the validated identity downstream as headers.
  const requestHeaders = new Headers(request.headers);
  // Pathname is exposed so layouts/RSCs can branch on the current route
  // without re-parsing the URL (server components don't have usePathname).
  requestHeaders.set('x-pathname', request.nextUrl.pathname);
  requestHeaders.set(RETURN_PATH_HEADER, `${pathname}${search}`);
  if (userId) {
    requestHeaders.set(SESSION_HEADER_USER_ID, userId);
    requestHeaders.set(SESSION_HEADER_USER_EMAIL, userEmail ?? '');
  } else {
    requestHeaders.delete(SESSION_HEADER_USER_ID);
    requestHeaders.delete(SESSION_HEADER_USER_EMAIL);
  }

  // ── Per-request CSP nonce, and the report-only candidate (B17 step 1) ──
  // A fresh nonce for every request, forwarded as x-nonce so a server
  // component on a signed-in route can hand it to an inline script of its own
  // (the next step). NOTHING HERE IS ENFORCED: the enforced
  // Content-Security-Policy is still next.config.ts's static header, and it
  // still allows 'unsafe-inline' and 'unsafe-eval'.
  //
  // On the signed-in routes (isReportOnlyCspPath: /dashboard, /platform,
  // /onboarding, every page of which `next build` lists as rendered per
  // request, and which reach this line only with a verified session; an
  // address there that matches no page is answered by app/(unmatched)'s
  // catch-all, which renders the not-found page per request, so its scripts
  // carry the nonce too: B17 step 2), the stricter
  // candidate goes out as Content-Security-Policy-Report-Only: a browser
  // runs the page as before and reports to /api/csp-report what the
  // candidate would have blocked. The same policy, with the same nonce, goes
  // on the REQUEST handed to the render: Next.js reads the nonce from there
  // and puts it on every script it writes (lib/security/csp.ts says where).
  // A request Content-Security-Policy header would win over it there, so any
  // the client sent is dropped. Every other route in the matcher (the sign-in,
  // reset and invite pages, the portal) gets no new header: some are
  // prerendered, and a prerendered page carries no nonce.
  //
  // Only a request for a page document gets it. A client-side navigation, a
  // prefetch and a Server Action (Next's `rsc` and `next-action` request
  // headers) answer a fetch(), where a policy header does nothing and would
  // only add some 1.5 KB to every answer; they go on as before this change.
  const nonce = newCspNonce();
  requestHeaders.set('x-nonce', nonce);
  const isDocumentRequest =
    request.headers.get('rsc') === null && request.headers.get('next-action') === null;
  const reportOnlyPolicy =
    userId !== null && isDocumentRequest && isReportOnlyCspPath(pathname)
      ? reportOnlyPolicyWith(nonce)
      : null;
  if (reportOnlyPolicy !== null) {
    requestHeaders.delete('content-security-policy');
    requestHeaders.set('content-security-policy-report-only', reportOnlyPolicy);
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  if (reportOnlyPolicy !== null) {
    response.headers.set('Content-Security-Policy-Report-Only', reportOnlyPolicy);
    response.headers.set('Reporting-Endpoints', CSP_REPORTING_ENDPOINTS);
  }
  // Apply any token-refresh cookies onto the final response.
  pendingCookies.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
  return response;
}
