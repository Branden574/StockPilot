import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import nextConfig from '../../next.config';

/**
 * Security wave E — MED-27 (Supabase CSP wildcard) and MED-28 (COOP/CORP).
 *
 * These assert the security PROPERTIES of the emitted header set, not the
 * literal strings the config happens to build today:
 *   • no CSP directive may allow a Supabase wildcard (any project);
 *   • the realtime socket must ship alongside the https origin (so nobody
 *     "narrows" the policy by deleting the wss entry and breaking realtime);
 *   • COOP must be popup-safe, because two flows read `window.open()`'s
 *     return value as their popup-blocked signal;
 *   • COEP must be absent;
 *   • CORP must be exactly one value per path, and must not cover the email
 *     assets that mail clients embed cross-origin.
 */

type HeaderRule = { source: string; headers: Array<{ key: string; value: string }> };

async function rules(): Promise<HeaderRule[]> {
  const fn = nextConfig.headers;
  if (!fn) throw new Error('next.config exports no headers()');
  return (await fn()) as HeaderRule[];
}

function headerValues(all: HeaderRule[], key: string): string[] {
  return all.flatMap((r) =>
    r.headers.filter((h) => h.key.toLowerCase() === key.toLowerCase()).map((h) => h.value),
  );
}

/** The emailed-link page (app/auth/confirm): three of these headers stand behind its press gate. */
const EMAILED_LINK_PAGE = '/auth/confirm';

/**
 * The rules that send `key` to `path`. One is right: with two a browser gets
 * two values, and with none it gets none.
 */
function sending(all: HeaderRule[], key: string, path: string): HeaderRule[] {
  return all.filter(
    (r) =>
      r.headers.some((h) => h.key.toLowerCase() === key.toLowerCase()) &&
      new RegExp(`^${r.source.replace(/\/:path\+$/, '/.+').replace(/\/:path\*$/, '/.*')}$`).test(
        path,
      ),
  );
}

async function csp(): Promise<string> {
  const values = headerValues(await rules(), 'Content-Security-Policy');
  expect(values).toHaveLength(1);
  return values[0]!;
}

describe('CSP — Supabase origin is pinned, not wildcarded (MED-27)', () => {
  it('allows no supabase wildcard anywhere in the policy', async () => {
    const policy = await csp();
    expect(policy).not.toContain('*.supabase.co');
    expect(policy).not.toContain('*.supabase.in');
    expect(policy).not.toMatch(/\*\.supabase/);
  });

  it('pins one concrete https host in connect-src, img-src and media-src', async () => {
    const policy = await csp();
    const directive = (name: string) =>
      policy
        .split(';')
        .map((d) => d.trim())
        .find((d) => d.startsWith(`${name} `))!;

    // A single `https://<host>` with no wildcard label, in every directive
    // that previously carried the wildcard.
    for (const name of ['connect-src', 'img-src', 'media-src']) {
      const d = directive(name);
      expect(d, name).toBeDefined();
      const supabaseSources = d.split(/\s+/).filter((s) => s.includes('supabase'));
      expect(supabaseSources.length, name).toBeGreaterThan(0);
      for (const source of supabaseSources) {
        expect(source, `${name} -> ${source}`).not.toContain('*');
      }
    }
  });

  it('keeps the realtime websocket origin alongside the https origin', async () => {
    const connect = (await csp())
      .split(';')
      .map((d) => d.trim())
      .find((d) => d.startsWith('connect-src '))!;
    const sources = connect.split(/\s+/);
    const https = sources.find((s) => s.startsWith('https://') && s.includes('supabase'));
    const wss = sources.find((s) => s.startsWith('wss://') && s.includes('supabase'));
    expect(https).toBeTruthy();
    expect(wss).toBeTruthy();
    // Same host, different scheme — a mismatch means realtime points somewhere
    // the REST client does not.
    expect(new URL(wss!).host).toBe(new URL(https!).host);
  });

  it('does not let next/image proxy an arbitrary Supabase project', async () => {
    const patterns = nextConfig.images?.remotePatterns ?? [];
    const supabase = patterns.filter((p) => String(p.hostname).includes('supabase'));
    expect(supabase.length).toBeGreaterThan(0);
    for (const p of supabase) {
      expect(String(p.hostname)).not.toContain('*');
    }
  });
});

describe('COOP / CORP / COEP (MED-28)', () => {
  it('sets a popup-safe COOP, never bare same-origin', async () => {
    const values = headerValues(await rules(), 'Cross-Origin-Opener-Policy');
    expect(values).toEqual(['same-origin-allow-popups']);
  });

  // The emailed-link page (app/auth/confirm, docket S25). Its one script,
  // the press gate, holds a press back until the account the link is for has
  // been on screen. The page's button is disabled until that script has run,
  // and POST refuses a press the script did not let through (route.test.ts
  // and press-gate.test.ts hold both). Three of the app's headers stand
  // behind that as a second line: this one, and the two that refuse a frame
  // (pinned to the page's path further down). Each keeps reaching the page,
  // in one value.
  it('sends COOP on the emailed-link page, in one value, as a second line behind its press gate', async () => {
    const covering = sending(await rules(), 'Cross-Origin-Opener-Policy', EMAILED_LINK_PAGE);
    // Exactly one rule, so the page gets one value: two would not parse.
    expect(covering).toHaveLength(1);
    const values = headerValues(covering, 'Cross-Origin-Opener-Policy');
    expect(values).toHaveLength(1);
    expect(values[0]).toMatch(/^same-origin(?:-allow-popups)?$/);
  });

  it('does not set COEP', async () => {
    expect(headerValues(await rules(), 'Cross-Origin-Embedder-Policy')).toEqual([]);
  });

  it('sets CORP same-origin for app paths', async () => {
    const all = await rules();
    const appRule = all.find((r) =>
      r.headers.some(
        (h) =>
          h.key === 'Cross-Origin-Resource-Policy' && h.value === 'same-origin',
      ),
    );
    expect(appRule).toBeDefined();
    const matches = (path: string) => new RegExp(`^${appRule!.source}$`).test(path);
    // Covers the app...
    expect(matches('/dashboard/inventory')).toBe(true);
    expect(matches('/api/v1/items')).toBe(true);
    // ...but must not match the email assets, or webmail image loads break.
    expect(matches('/email/lock@2x.gif')).toBe(false);
    expect(matches('/email-logo.png')).toBe(false);
    expect(matches('/opengraph-image')).toBe(false);
  });

  it('never emits two CORP values for the same path (an unparseable CORP fails OPEN)', async () => {
    const all = await rules();
    // Compile each CORP rule's source into a matcher and check no test path is
    // covered by more than one.
    const corpRules = all.filter((r) =>
      r.headers.some((h) => h.key === 'Cross-Origin-Resource-Policy'),
    );
    const matchers = corpRules.map((r) => ({
      re: new RegExp(`^${r.source.replace(/\/:path\+$/, '/.+').replace(/\/:path\*$/, '/.*')}$`),
      value: r.headers.find((h) => h.key === 'Cross-Origin-Resource-Policy')!.value,
    }));
    for (const path of [
      '/',
      '/dashboard',
      '/dashboard/inventory',
      '/api/v1/items',
      '/email',
      '/email/lock@2x.gif',
      '/email/motion/route@2x.gif',
      '/email-logo.png',
      '/opengraph-image',
    ]) {
      const hits = matchers.filter((m) => m.re.test(path));
      expect(hits.length, `${path} matched ${hits.length} CORP rules`).toBeLessThanOrEqual(1);
    }
  });

  it('leaves the cross-origin-embedded email assets unrestricted', async () => {
    const all = await rules();
    const emailRule = all.find((r) => r.source.startsWith('/email/:path'));
    expect(emailRule).toBeDefined();
    expect(
      emailRule!.headers.find((h) => h.key === 'Cross-Origin-Resource-Policy')?.value,
    ).toBe('cross-origin');
  });
});

describe('the pre-existing header set is not regressed', () => {
  it('still ships HSTS, nosniff, DENY framing and a referrer policy', async () => {
    const all = await rules();
    expect(headerValues(all, 'Strict-Transport-Security')[0]).toContain('max-age=');
    expect(headerValues(all, 'X-Content-Type-Options')).toEqual(['nosniff']);
    expect(headerValues(all, 'X-Frame-Options')).toEqual(['DENY']);
    expect(headerValues(all, 'Referrer-Policy')[0]).toBeTruthy();
  });

  it('keeps frame-ancestors none and object-src none in the CSP', async () => {
    const policy = await csp();
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
  });

  // The two pins above read every rule at once, so they would still pass if
  // the headers moved to a rule for other paths. Both are part of the second
  // line behind the emailed-link page's press gate (see the COOP pin for that
  // page above): no site can show the page in a frame.
  it('sends the two headers that refuse a frame on the emailed-link page, each in one value', async () => {
    const all = await rules();
    const frameOptions = sending(all, 'X-Frame-Options', EMAILED_LINK_PAGE);
    expect(frameOptions).toHaveLength(1);
    expect(headerValues(frameOptions, 'X-Frame-Options')).toEqual(['DENY']);
    const policyRules = sending(all, 'Content-Security-Policy', EMAILED_LINK_PAGE);
    expect(policyRules).toHaveLength(1);
    const policies = headerValues(policyRules, 'Content-Security-Policy');
    expect(policies).toHaveLength(1);
    expect(policies[0]!.split(';').map((d) => d.trim())).toContain("frame-ancestors 'none'");
  });
});

/**
 * B17 step 1 (report-only): the stricter policy goes out only as the proxy's
 * Content-Security-Policy-Report-Only on signed-in routes
 * (lib/supabase/middleware.csp-report-only.test.ts). This config's ENFORCED
 * header is the one it sent before, byte for byte, and no rule here sends a
 * report-only policy to any path, so a public, prerendered or cached page
 * gets nothing new.
 */
describe('B17 step 1: the enforced header is unchanged and nothing report-only is static', () => {
  /** next.config.ts's policy as it was built inline before B17 (origin/main a6ac30a9d, lines 282-312). */
  function enforcedBeforeB17(production: boolean): string {
    const raw = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
    let url: URL;
    try {
      url = new URL(raw && raw.length > 0 ? raw : 'https://xizpqmhhslgzbuqtjubv.supabase.co');
    } catch {
      url = new URL('https://xizpqmhhslgzbuqtjubv.supabase.co');
    }
    const http = url.origin;
    const ws = `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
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

  it('sends the same enforced Content-Security-Policy as before, byte for byte, in a production build', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(await csp()).toBe(enforcedBeforeB17(true));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('and outside one', async () => {
    expect(process.env.NODE_ENV).not.toBe('production');
    expect(await csp()).toBe(enforcedBeforeB17(false));
  });

  it('still sends it on every path, from one rule', async () => {
    const all = await rules();
    for (const path of ['/', '/pricing', '/dashboard', '/dashboard/inventory', '/r/abc', '/api/csp-report']) {
      expect(sending(all, 'Content-Security-Policy', path), path).toHaveLength(1);
    }
  });

  it('sends no report-only policy and no reporting endpoint from the static config, to any path', async () => {
    const all = await rules();
    expect(headerValues(all, 'Content-Security-Policy-Report-Only')).toEqual([]);
    expect(headerValues(all, 'Reporting-Endpoints')).toEqual([]);
    expect(headerValues(all, 'Report-To')).toEqual([]);
  });
});

/**
 * B17: SECURITY.md and the ASVS mapping describe the policy this config
 * sends, not a stricter one. SECURITY.md first claimed "CSP with
 * strict-dynamic", then said the policy limits the origins a script can "send
 * data to". With inline scripts allowed and no directive over navigation, an
 * injected script sends data anywhere by navigating the page or opening a
 * window; connect-src, img-src, media-src, frame-src and form-action cover
 * requests, images, media, frames and form posts only. When a nonce policy
 * replaces 'unsafe-inline', the first test fails: rewrite both documents with
 * it, and give /auth/confirm's inline press gate (app/auth/confirm/press-gate.ts,
 * docket S25) the nonce, or browsers stop running it and nobody can press the
 * page's button (it is disabled until that script has run). Step 1 of that
 * (report-only, signed-in routes only) changes none of this: the last test
 * holds both documents to saying so.
 */
describe('SECURITY.md and the ASVS mapping say what this CSP does not stop (B17)', () => {
  const ROOT = path.resolve(__dirname, '../../../..');
  const doc = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\s+/g, ' ');
  const DOCS = [
    ['SECURITY.md', doc('SECURITY.md')],
    ['docs/security/asvs-mapping.md', doc('docs/security/asvs-mapping.md')],
  ] as const;

  it('the policy allows inline scripts, has no nonce or strict-dynamic, and governs no navigation', async () => {
    const directives = (await csp()).split(';').map((d) => d.trim());
    const scriptSrc = directives.find((d) => d.startsWith('script-src '));
    expect(scriptSrc).toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'strict-dynamic'");
    expect(scriptSrc).not.toContain("'nonce-");
    expect(directives.filter((d) => d.startsWith('navigate-to'))).toEqual([]);
  });

  // Mutation caught: either document saying the policy limits where a script
  // can send data, or dropping the navigation caveat.
  it('so neither document says it contains what an injected script sends, and both say how the data gets out', () => {
    for (const [name, text] of DOCS) {
      expect(text, name).not.toMatch(/\bsends? data to\b/i);
      expect(text, name).toMatch(/does not stop an injected (?:inline )?script from running/);
      expect(text, name).toMatch(
        /sending data away, for example by navigating the page or opening a window/,
      );
      expect(text, name).toMatch(/no directive in (?:this|the) policy governs navigation/);
    }
  });

  // B17 step 1. Mutation caught: either document calling the stricter policy
  // enforced, saying it covers every page, or dropping where it is sent.
  it('both say the stricter policy is report-only, enforces nothing, and is on the signed-in routes only', () => {
    for (const [name, text] of DOCS) {
      expect(text, name).toMatch(/report-only/);
      expect(text, name).toContain('`Content-Security-Policy-Report-Only`');
      expect(text, name).toMatch(/enforces nothing/);
      expect(text, name).toMatch(/`\/dashboard`, `\/platform`,? (?:and )?`\/onboarding`/);
      expect(text, name).toMatch(/Public, prerendered and cached pages get no new header/);
      expect(text, name).toContain('`/api/csp-report`');
      expect(text, name).not.toMatch(/nonce policy is planned/);
      // An address under those routes that matches no page used to get the
      // prebuilt not-found page (no nonce on its scripts). Since B17 step 2 a
      // catch-all renders it for the request (app/(unmatched)); both
      // documents say so, and neither says the old answer any more.
      expect(text, name).not.toMatch(/every page of which is rendered per request|`\/onboarding`, all rendered per request/);
      expect(text, name).not.toMatch(/answered with the prebuilt not-found page/);
      expect(text, name).toMatch(/catch-all that renders the not-found page for the request/);
      expect(text, name).toMatch(/reports are a guide, not proof/);
      expect(text, name).not.toMatch(/strict CSP is (?:now )?enforced|enforces a nonce/i);
    }
  });
});
