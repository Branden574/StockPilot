// @vitest-environment node
import { getScriptNonceFromHeader } from 'next/dist/server/app-render/get-script-nonce-from-header';
import { describe, expect, it } from 'vitest';

import {
  CSP_REPORT_GROUP,
  CSP_REPORT_PATH,
  CSP_REPORTING_ENDPOINTS,
  enforcedContentSecurityPolicy,
  FIRST_PAINT_SCRIPT_HASHES,
  isReportOnlyCspPath,
  newCspNonce,
  reportOnlyContentSecurityPolicy,
  reportOnlyPolicyFor,
  supabaseOrigins,
} from './csp';

/**
 * Docket B17, step 1: the stricter policy is a report-only candidate, and the
 * ENFORCED policy does not change.
 */

/**
 * The enforced policy exactly as next.config.ts built it inline before this
 * module (origin/main a6ac30a9d, apps/web/next.config.ts lines 282-312), with
 * the Supabase origins filled in. Written out, not built, so any change to
 * the enforced header fails here.
 */
function enforcedBeforeB17(http: string, ws: string, production: boolean): string {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    `img-src 'self' data: blob: ${http} https://images.unsplash.com https://avatars.githubusercontent.com https://q.stripe.com https://www.googletagmanager.com https://tile.openstreetmap.org https://api.maptiler.com https://books.google.com https://books.googleusercontent.com https://covers.openlibrary.org https://archive.org https://*.archive.org https://www.loc.gov https://tile.loc.gov`,
    `media-src 'self' blob: data: ${http}`,
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://*.vercel-scripts.com https://va.vercel-scripts.com",
    `connect-src 'self' ${http} ${ws} https://api.resend.com https://api.stripe.com https://*.vercel-insights.com https://generativelanguage.googleapis.com https://tile.openstreetmap.org https://api.maptiler.com`,
    "frame-src 'self' https://js.stripe.com",
    "worker-src 'self' blob:",
    ...(production ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

const PROD = supabaseOrigins(undefined);
const LOCAL = supabaseOrigins('http://127.0.0.1:54321');

function parse(policy: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of policy.split(';').map((s) => s.trim()).filter(Boolean)) {
    const name = d.split(/\s+/, 1)[0]!;
    expect(out.has(name), `${name} appears twice`).toBe(false);
    out.set(name, d);
  }
  return out;
}

describe('the enforced policy is byte for byte the one sent before B17', () => {
  it.each([
    ['production project, production build', PROD, true],
    ['production project, development', PROD, false],
    ['local stack, production build', LOCAL, true],
    ['local stack, development', LOCAL, false],
  ] as const)('%s', (_label, origins, production) => {
    expect(enforcedContentSecurityPolicy(origins, production)).toBe(
      enforcedBeforeB17(origins.http, origins.ws, production),
    );
  });

  it('keeps the Supabase origins as next.config.ts resolved them', () => {
    expect(PROD).toEqual({
      http: 'https://xizpqmhhslgzbuqtjubv.supabase.co',
      ws: 'wss://xizpqmhhslgzbuqtjubv.supabase.co',
      protocol: 'https',
      hostname: 'xizpqmhhslgzbuqtjubv.supabase.co',
      port: '',
    });
    expect(LOCAL).toMatchObject({ http: 'http://127.0.0.1:54321', ws: 'ws://127.0.0.1:54321', port: '54321' });
    expect(supabaseOrigins('  ')).toEqual(PROD);
    expect(supabaseOrigins('not a url')).toEqual(PROD);
  });
});

/**
 * B17 step 2: the report-only candidate written out word for word, as the
 * proxy sends it from a production build for the production project, with
 * this nonce. Written out, not built, so any change to the stricter policy
 * (a directive, a host, a hash, the order) fails here and is a deliberate edit.
 * The hashes are the first-paint scripts' (app/layout.csp-hashes.test.tsx
 * computes them from the scripts' text).
 */
const PINNED_REPORT_ONLY_PRODUCTION =
  "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; " +
  "img-src 'self' data: blob: https://xizpqmhhslgzbuqtjubv.supabase.co https://images.unsplash.com https://avatars.githubusercontent.com https://q.stripe.com https://www.googletagmanager.com https://tile.openstreetmap.org https://api.maptiler.com https://books.google.com https://books.googleusercontent.com https://covers.openlibrary.org https://archive.org https://*.archive.org https://www.loc.gov https://tile.loc.gov; " +
  "media-src 'self' blob: data: https://xizpqmhhslgzbuqtjubv.supabase.co; " +
  "font-src 'self' data:; " +
  "style-src 'self' 'unsafe-inline'; " +
  "script-src 'self' 'nonce-AAECAwQFBgcICQoLDA0ODw' " +
  "'sha256-zYkgG8HbLY7a9PKdKIwxQEkyEE6g9VzJwBoMkktZSV4=' " +
  "'sha256-Lc6CZObrw3TLMUOB1FMO9ujFUNEhv8eSCqYQl0zXzAo=' " +
  "'sha256-8qTsECUjqSHubefWD8IkBCgAcc8NrnRQejn+SBSEkKM=' " +
  "'strict-dynamic' https://js.stripe.com https://*.vercel-scripts.com https://va.vercel-scripts.com; " +
  "connect-src 'self' https://xizpqmhhslgzbuqtjubv.supabase.co wss://xizpqmhhslgzbuqtjubv.supabase.co https://api.resend.com https://api.stripe.com https://*.vercel-insights.com https://generativelanguage.googleapis.com https://tile.openstreetmap.org https://api.maptiler.com; " +
  "frame-src 'self' https://js.stripe.com; " +
  "worker-src 'self' blob:; " +
  'report-uri /api/csp-report; ' +
  'report-to csp-report-only';

describe('B17 step 2: the report-only candidate, pinned word for word', () => {
  it('production build, production project', () => {
    expect(reportOnlyContentSecurityPolicy(PROD, true, 'AAECAwQFBgcICQoLDA0ODw')).toBe(PINNED_REPORT_ONLY_PRODUCTION);
  });

  it("development differs only by 'unsafe-eval' after 'strict-dynamic'", () => {
    expect(reportOnlyContentSecurityPolicy(PROD, false, 'AAECAwQFBgcICQoLDA0ODw')).toBe(
      PINNED_REPORT_ONLY_PRODUCTION.replace("'strict-dynamic'", "'strict-dynamic' 'unsafe-eval'"),
    );
  });

  it('the enforced policy has no hash and no nonce: they would switch off its unsafe-inline', () => {
    for (const production of [true, false]) {
      const enforced = enforcedContentSecurityPolicy(PROD, production);
      expect(enforced).not.toMatch(/'sha256-|'nonce-|'strict-dynamic'/);
    }
  });
});

describe('the report-only candidate', () => {
  const NONCE = 'AAECAwQFBgcICQoLDA0ODw';

  it('script-src: the nonce, the first-paint hashes and strict-dynamic, no unsafe-inline and no unsafe-eval (production)', () => {
    const scriptSrc = parse(reportOnlyContentSecurityPolicy(PROD, true, NONCE)).get('script-src')!;
    expect(scriptSrc.split(/\s+/)).toEqual([
      'script-src',
      "'self'",
      `'nonce-${NONCE}'`,
      ...FIRST_PAINT_SCRIPT_HASHES,
      "'strict-dynamic'",
      'https://js.stripe.com',
      'https://*.vercel-scripts.com',
      'https://va.vercel-scripts.com',
    ]);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
  });

  it("development adds only 'unsafe-eval' (React needs it there), never 'unsafe-inline'", () => {
    const scriptSrc = parse(reportOnlyContentSecurityPolicy(PROD, false, NONCE)).get('script-src')!;
    expect(scriptSrc).toContain("'unsafe-eval'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).toContain(`'nonce-${NONCE}'`);
  });

  it('every other directive is the enforced one, in the same order: the reports are about scripts only', () => {
    for (const production of [true, false]) {
      for (const origins of [PROD, LOCAL]) {
        const enforced = parse(enforcedContentSecurityPolicy(origins, production));
        const candidate = parse(reportOnlyContentSecurityPolicy(origins, production, NONCE));
        enforced.delete('upgrade-insecure-requests');
        enforced.delete('script-src');
        const rest = new Map(candidate);
        rest.delete('script-src');
        rest.delete('report-uri');
        rest.delete('report-to');
        expect([...rest.entries()]).toEqual([...enforced.entries()]);
      }
    }
  });

  it('reports to the first-party endpoint by both report-uri and report-to, and leaves out upgrade-insecure-requests', () => {
    const candidate = parse(reportOnlyContentSecurityPolicy(PROD, true, NONCE));
    expect(candidate.get('report-uri')).toBe(`report-uri ${CSP_REPORT_PATH}`);
    expect(candidate.get('report-to')).toBe(`report-to ${CSP_REPORT_GROUP}`);
    expect(CSP_REPORT_PATH).toBe('/api/csp-report');
    expect(CSP_REPORTING_ENDPOINTS).toBe('csp-report-only="/api/csp-report"');
    // A browser ignores it in a report-only policy; the enforced one has it.
    expect(candidate.has('upgrade-insecure-requests')).toBe(false);
  });

  it('Next.js reads back exactly the nonce it was built with', () => {
    for (let i = 0; i < 50; i++) {
      const nonce = newCspNonce();
      expect(getScriptNonceFromHeader(reportOnlyContentSecurityPolicy(PROD, true, nonce))).toBe(nonce);
    }
  });

  it('the precomputed builder gives the same policy as the one-shot builder', () => {
    const build = reportOnlyPolicyFor(PROD, true);
    expect(build(NONCE)).toBe(reportOnlyContentSecurityPolicy(PROD, true, NONCE));
    expect(build('other')).toContain("'nonce-other'");
    expect(build(NONCE)).not.toContain('\u0000');
  });
});

describe('newCspNonce', () => {
  it('is 128 bits of base64 with no padding, and new every time', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const nonce = newCspNonce();
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}$/);
      expect(Buffer.from(nonce, 'base64')).toHaveLength(16);
      seen.add(nonce);
    }
    expect(seen.size).toBe(1000);
  });
});

describe('isReportOnlyCspPath: the signed-in routes', () => {
  it.each([
    '/dashboard',
    '/dashboard/inventory',
    '/dashboard/inventory/3f2c9a8e-0000-4000-8000-000000000000',
    '/platform',
    '/platform/orgs/abc',
    '/onboarding',
  ])('%s gets the candidate', (path) => {
    expect(isReportOnlyCspPath(path)).toBe(true);
  });

  it.each([
    '/',
    '/dashboardx',
    '/platformer',
    '/signin',
    '/signin/mfa',
    '/signup',
    '/reset',
    '/reset/complete',
    '/invite/abc',
    '/portal',
    '/portal/orders',
    '/p/items/abc',
    '/r/abc',
    '/r/track',
    '/orders/sign/abc',
    '/pricing',
    '/api/csp-report',
  ])('%s does not', (path) => {
    expect(isReportOnlyCspPath(path)).toBe(false);
  });
});
