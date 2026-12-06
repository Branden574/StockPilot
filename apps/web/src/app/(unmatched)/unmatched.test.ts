// @vitest-environment node
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Docket B17 step 2: an address under a signed-in prefix that matches no page
 * (/dashboard/picking, /platform/x) used to be answered with Next's prebuilt
 * not-found page. That page is static, so its scripts carry no nonce, yet it
 * goes out with the proxy's report-only policy: the browser reported every
 * one of its script files and inline scripts (the 17 same-origin reports on
 * /dashboard/picking). A catch-all page under each prefix now answers such an
 * address: it waits for the request (connection(), so it is never prerendered)
 * and calls notFound(), so the same root not-found page is rendered for the
 * request, with the nonce on Next's scripts. Pinned here: one catch-all per
 * report-only prefix, each per-request and not-found, and nothing else in the
 * group.
 */

const connection = vi.fn(async () => {});
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: () => connection(),
}));

import { REPORT_ONLY_CSP_PREFIXES } from '@/lib/security/csp';

import DashboardUnmatched from './dashboard/[...missing]/page';
import OnboardingUnmatched from './onboarding/[...missing]/page';
import PlatformUnmatched from './platform/[...missing]/page';

const PAGES: Record<string, () => Promise<unknown>> = {
  '/dashboard': DashboardUnmatched,
  '/platform': PlatformUnmatched,
  '/onboarding': OnboardingUnmatched,
};

beforeEach(() => {
  connection.mockClear();
});

describe('an address under a signed-in prefix that matches no page', () => {
  it('every report-only prefix has its catch-all, and the group holds nothing else', () => {
    expect(Object.keys(PAGES).sort()).toEqual([...REPORT_ONLY_CSP_PREFIXES].sort());
    const here = path.dirname(new URL(import.meta.url).pathname);
    for (const prefix of REPORT_ONLY_CSP_PREFIXES) {
      expect(existsSync(path.join(here, prefix.slice(1), '[...missing]', 'page.tsx')), prefix).toBe(
        true,
      );
    }
    const folders = readdirSync(here, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `/${e.name}`)
      .sort();
    expect(folders).toEqual([...REPORT_ONLY_CSP_PREFIXES].sort());
  });

  // Review S2. A loading.tsx here would put the page inside Suspense: the
  // shell would stream with 200 before notFound() throws, so every unknown
  // address would become a soft 404. A layout.tsx (or template, error,
  // not-found, default) would run, or show, for every unknown address. So the
  // whole tree of the group is pinned, file by file.
  it('the group holds exactly these files: no layout, loading, template or error boundary anywhere in it', () => {
    const here = path.dirname(new URL(import.meta.url).pathname);
    const files: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(dir, e.name), r);
        else files.push(r);
      }
    };
    walk(here, '');
    expect(files.sort()).toEqual(
      [
        'not-found-for-request.ts',
        'unmatched.test.ts',
        ...REPORT_ONLY_CSP_PREFIXES.map((p) => `${p.slice(1)}/[...missing]/page.tsx`),
      ].sort(),
    );
  });

  it.each(Object.entries(PAGES))(
    '%s/<unknown>: waits for the request, then not found',
    async (_prefix, Page) => {
      let thrown: unknown;
      try {
        await Page();
      } catch (e) {
        thrown = e;
      }
      expect(connection).toHaveBeenCalledTimes(1);
      expect((thrown as { digest?: string } | undefined)?.digest).toBe(
        'NEXT_HTTP_ERROR_FALLBACK;404',
      );
    },
  );
});
