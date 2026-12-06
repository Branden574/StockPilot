/**
 * The app's Content Security Policies, built in one place.
 *
 * TWO POLICIES (docket B17, step 1 of the stricter policy):
 *
 *   ENFORCED. `enforcedContentSecurityPolicy`: the one static
 *   `Content-Security-Policy` header next.config.ts sends on every path. It is
 *   exactly the policy next.config.ts built inline before this module existed,
 *   byte for byte (csp.test.ts pins the whole string, and
 *   src/test/security-headers.test.ts reads it through next.config.ts).
 *   script-src still allows 'unsafe-inline' and 'unsafe-eval'.
 *
 *   REPORT-ONLY CANDIDATE. `reportOnlyContentSecurityPolicy`: the stricter
 *   policy, sent as `Content-Security-Policy-Report-Only` by the proxy
 *   (lib/supabase/middleware.ts) on the signed-in routes only
 *   (`isReportOnlyCspPath`). A browser enforces nothing of it: it reports
 *   what the policy would have blocked to /api/csp-report and runs the page
 *   as before. It is the enforced policy with three changes:
 *     - script-src: a per-request nonce, the sha256 of each first-paint
 *       script (FIRST_PAINT_SCRIPT_HASHES, step 2) and 'strict-dynamic' in
 *       place of 'unsafe-inline' and 'unsafe-eval' (development keeps
 *       'unsafe-eval', which React needs there to rebuild server error
 *       stacks; production never has it);
 *     - no upgrade-insecure-requests (a browser ignores it in a report-only
 *       policy and says so in the console; the enforced policy still sends it);
 *     - report-uri and report-to, naming /api/csp-report.
 *   Every other directive is the enforced one's, in the same order, so a
 *   report is about scripts only (csp.test.ts fails if the two drift).
 *
 * Next.js puts the nonce on its own scripts by itself: when a page is
 * rendered for a request, it reads the request's `Content-Security-Policy`
 * header, else its `Content-Security-Policy-Report-Only` header, takes the
 * nonce from script-src (next/dist/server/route-modules/app-page/
 * parse-request-headers.js, Next 16.4.3) and adds it to every script it
 * writes. The proxy therefore sets the report-only policy on the REQUEST it
 * hands to the render as well as on the response, with the same nonce. A
 * page Next serves from a prerender or a cache gets no nonce, which is why
 * the candidate goes only to routes that are already rendered per request.
 *
 * Plain module, NO IMPORTS: next.config.ts imports it (a config may import
 * only modules that import nothing), and the proxy runs it on every
 * signed-in request.
 */

/** This project's Supabase origins, as the policies name them. */
export interface SupabaseOrigins {
  /** e.g. `https://xizpqmhhslgzbuqtjubv.supabase.co` */
  http: string;
  /** e.g. `wss://xizpqmhhslgzbuqtjubv.supabase.co` */
  ws: string;
  protocol: 'http' | 'https';
  hostname: string;
  port: string;
}

// ── Supabase origin pinning (security wave E, MED-27) ────────────────────────
// The CSP used to allow `https://*.supabase.co` + `wss://*.supabase.co` (and
// `*.supabase.in`), which permits EVERY Supabase project on the planet, not
// just ours: a stored-XSS payload could exfiltrate to an attacker's own free
// Supabase project and the CSP would wave it through. Narrow to this project's
// single host.
//
// Everything the browser talks to lives on ONE host — `<ref>.supabase.co`
// serves REST (`/rest/v1`), auth (`/auth/v1`), storage (`/storage/v1`) and
// realtime (`wss://…/realtime/v1/websocket`); the only Supabase subdomain that
// would differ is `<ref>.functions.supabase.co`, and this app deploys no edge
// functions (no `functions.invoke` call anywhere in web or mobile). So one
// origin for http(s) plus its wss twin is the complete set.
//
// Derived from `NEXT_PUBLIC_SUPABASE_URL` so a preview/branch/local stack
// pins ITS OWN host rather than needing a config edit — including the local
// `http://127.0.0.1:54321` stack, which the old wildcard never covered at all.
// Next.js loads `.env*` before evaluating next.config.ts, so the var is present
// for `next build` / `next dev`; the fallback is the production project so a
// build with no env at all still emits a NARROW policy rather than a wildcard.
const SUPABASE_FALLBACK_URL = 'https://xizpqmhhslgzbuqtjubv.supabase.co';

/** The origins of `rawUrl` (NEXT_PUBLIC_SUPABASE_URL), or of the production project when it is unset or unreadable. */
export function supabaseOrigins(rawUrl: string | undefined): SupabaseOrigins {
  const raw = rawUrl?.trim();
  let url: URL;
  try {
    url = new URL(raw && raw.length > 0 ? raw : SUPABASE_FALLBACK_URL);
  } catch {
    url = new URL(SUPABASE_FALLBACK_URL);
  }
  const secure = url.protocol === 'https:';
  return {
    http: url.origin,
    ws: `${secure ? 'wss:' : 'ws:'}//${url.host}`,
    protocol: secure ? 'https' : 'http',
    hostname: url.hostname,
    port: url.port,
  };
}

/** Where browsers send the report-only policy's reports (app/api/csp-report/route.ts). */
export const CSP_REPORT_PATH = '/api/csp-report';

/** The report-to group the `Reporting-Endpoints` response header names. */
export const CSP_REPORT_GROUP = 'csp-report-only';

/** The `Reporting-Endpoints` header value that goes with the report-only policy. */
export const CSP_REPORTING_ENDPOINTS = `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"`;

/**
 * The routes that get the report-only candidate: the ones the proxy refuses
 * without a verified session (PROTECTED_PREFIXES in lib/supabase/middleware.ts),
 * every page of which `next build` lists as rendered per request (ƒ). An
 * address under them that matches no page is answered by that prefix's
 * catch-all in app/(unmatched)/ (step 2), which renders the root not-found
 * page for the request, so its scripts carry the nonce too. Before it, such
 * an address got Next's prebuilt not-found page, whose scripts carry no
 * nonce: every one of its script files was reported (the 17 same-origin
 * reports on /dashboard/picking, a path with no page). Public, prerendered
 * and cached pages are not here and get nothing new.
 */
export const REPORT_ONLY_CSP_PREFIXES = ['/dashboard', '/platform', '/onboarding'] as const;

/** True for a path at or under one of REPORT_ONLY_CSP_PREFIXES (`/dashboardx` is not). */
export function isReportOnlyCspPath(pathname: string): boolean {
  return REPORT_ONLY_CSP_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** script-src of the enforced policy. Kept apart so the candidate can say what it replaces. */
const ENFORCED_SCRIPT_SRC =
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://*.vercel-scripts.com https://va.vercel-scripts.com";

/**
 * The sha256 of each inline first-paint script the root layout renders
 * (app/layout.tsx), in the candidate's script-src (docket B17 step 2). The
 * root layout cannot read the request's nonce without making every public page
 * dynamic, so these scripts are allowed by their text instead:
 *   - the light/dark script (components/theme/theme-script.ts), every rollout;
 *   - the Liquid Glass script (components/theme/appearance-script.ts), as the
 *     `opt-in` and as the `default` rollout write it (the build has one of the
 *     two, or none under `off`).
 * Fixed text, so fixed hashes: this module imports nothing (next.config.ts
 * imports it). app/layout.csp-hashes.test.tsx computes each hash from the
 * text the layout renders and fails if the list here is missing one or keeps a
 * stale one. A hash allows only that exact text, so an unused one is harmless.
 * Never in the ENFORCED policy: a hash there would make browsers ignore its
 * 'unsafe-inline', which every page's other inline scripts (Next's own on a
 * prerendered page, with no nonce) still need.
 */
export const FIRST_PAINT_SCRIPT_HASHES = [
  // components/theme/theme-script.ts THEME_FIRST_PAINT_SCRIPT
  "'sha256-zYkgG8HbLY7a9PKdKIwxQEkyEE6g9VzJwBoMkktZSV4='",
  // components/theme/appearance-script.ts appearanceScript('opt-in')
  "'sha256-Lc6CZObrw3TLMUOB1FMO9ujFUNEhv8eSCqYQl0zXzAo='",
  // components/theme/appearance-script.ts appearanceScript('default')
  "'sha256-8qTsECUjqSHubefWD8IkBCgAcc8NrnRQejn+SBSEkKM='",
] as const;

/** The script hosts the enforced policy names, kept in the candidate for browsers that do not know 'strict-dynamic'. */
const SCRIPT_HOSTS = 'https://js.stripe.com https://*.vercel-scripts.com https://va.vercel-scripts.com';

/**
 * Every directive of the enforced policy in order, with script-src given by
 * the caller. `upgrade-insecure-requests` is the caller's to add.
 */
function directives(supabase: SupabaseOrigins, scriptSrc: string): string[] {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    // tile.openstreetmap.org + api.maptiler.com power the live delivery-tracking
    // basemap (MapLibre). Without them the customer's tracking map is blank.
    // External book-cover hosts (books.google.com … tile.loc.gov) mirror
    // images.remotePatterns in next.config.ts + COVER_HOST_ALLOWLIST in
    // server/services/books-import.ts — bulk-imported covers are plain
    // <img>/next-image loads from these origins.
    `img-src 'self' data: blob: ${supabase.http} https://images.unsplash.com https://avatars.githubusercontent.com https://q.stripe.com https://www.googletagmanager.com https://tile.openstreetmap.org https://api.maptiler.com https://books.google.com https://books.googleusercontent.com https://covers.openlibrary.org https://archive.org https://*.archive.org https://www.loc.gov https://tile.loc.gov`,
    // Supabase storage signed URLs power procedure video playback —
    // without them in media-src the <video> tag is blocked by CSP
    // and the user sees a black box on the procedure detail page.
    `media-src 'self' blob: data: ${supabase.http}`,
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    scriptSrc,
    // tile.openstreetmap.org + api.maptiler.com: MapLibre fetches raster/vector
    // map tiles (and MapTiler style/glyphs/sprite) via fetch() → connect-src.
    // `supabase.ws` is the realtime socket (wss://<ref>.supabase.co/realtime
    // /v1/websocket) — dropping it would kill every live subscription and the
    // permission/force-logout broadcast channel, so the two always ship as a
    // pair.
    `connect-src 'self' ${supabase.http} ${supabase.ws} https://api.resend.com https://api.stripe.com https://*.vercel-insights.com https://generativelanguage.googleapis.com https://tile.openstreetmap.org https://api.maptiler.com`,
    "frame-src 'self' https://js.stripe.com",
    "worker-src 'self' blob:",
  ];
}

/**
 * The enforced `Content-Security-Policy` (next.config.ts). Notable choices:
 *   • script-src includes 'unsafe-inline' + 'unsafe-eval'. A previous attempt
 *     to add 'strict-dynamic' to this static header broke the dashboard — the
 *     directive makes browsers IGNORE 'unsafe-inline', and a header built once
 *     for every page cannot carry a per-request nonce for Next.js's inline
 *     scripts. The stricter policy is the per-request report-only candidate
 *     below, never 'strict-dynamic' added here alone.
 *   • img-src lists explicit origins so stored XSS can't exfil
 *     via <img src="evil.com/?...">.
 *   • script-src origin allowlist still pins where off-domain
 *     scripts can come from, which catches the most common
 *     stored-XSS payloads.
 */
export function enforcedContentSecurityPolicy(
  supabase: SupabaseOrigins,
  production: boolean,
): string {
  return [
    ...directives(supabase, ENFORCED_SCRIPT_SRC),
    ...(production ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

/**
 * The report-only candidate for one response, given that response's nonce
 * (see the module header for how it differs from the enforced policy).
 * `production` false adds 'unsafe-eval', as Next.js's guide does for
 * development; a production build never has it.
 */
export function reportOnlyContentSecurityPolicy(
  supabase: SupabaseOrigins,
  production: boolean,
  nonce: string,
): string {
  return reportOnlyPolicyFor(supabase, production)(nonce);
}

/**
 * The candidate with everything but the nonce worked out once: the proxy
 * holds one of these per instance, so a request adds one string join.
 */
export function reportOnlyPolicyFor(
  supabase: SupabaseOrigins,
  production: boolean,
): (nonce: string) => string {
  const SLOT = '\u0000nonce\u0000';
  const scriptSrc = `script-src 'self' 'nonce-${SLOT}' ${FIRST_PAINT_SCRIPT_HASHES.join(' ')} 'strict-dynamic'${production ? '' : " 'unsafe-eval'"} ${SCRIPT_HOSTS}`;
  const [before, after] = [
    ...directives(supabase, scriptSrc),
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ]
    .join('; ')
    .split(SLOT) as [string, string];
  return (nonce) => `${before}${nonce}${after}`;
}

/**
 * A nonce for one response: 16 random bytes (128 bits, the size CSP Level 3
 * asks for), base64 without padding. Next.js reads nonces of this alphabet
 * (`[A-Za-z0-9+/_-]+={0,2}`).
 */
export function newCspNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/=+$/, '');
}
