import { createHash } from 'node:crypto';

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Docket B17 step 2: the root layout's inline first-paint scripts (the
 * light/dark one, and the Liquid Glass one when the rollout is on) run under
 * the stricter policy by their sha256, not a nonce: the root layout cannot read
 * the request's nonce without making every public page dynamic. Pinned here,
 * for every rollout: each inline script the layout renders that a browser would
 * run has its hash in the report-only candidate's script-src, computed here
 * from the text the layout writes; and the candidate carries no other hash.
 * So a change to either script fails this test until the hash in
 * lib/security/csp.ts (FIRST_PAINT_SCRIPT_HASHES) follows it.
 */

vi.mock('next/font/google', () => {
  const font = () => ({ variable: 'font-var', className: 'font' });
  return { Inter: font, Inter_Tight: font, Instrument_Serif: font, JetBrains_Mono: font };
});
vi.mock('./globals.css', () => ({}));
vi.mock('../styles/liquid-glass/globals.glass.css', () => ({}));
vi.mock('@/components/analytics/posthog-provider', () => ({
  PostHogProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/perf/web-vitals-reporter', () => ({ WebVitalsReporter: () => null }));
vi.mock('@/components/ui/sonner', () => ({ Toaster: () => null }));
vi.mock('@/server/actions/appearance', () => ({
  setMyAppearanceAction: vi.fn(),
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
  }),
}));

import {
  FIRST_PAINT_SCRIPT_HASHES,
  reportOnlyContentSecurityPolicy,
  supabaseOrigins,
} from '@/lib/security/csp';

import RootLayout from './layout';

afterEach(() => {
  vi.unstubAllEnvs();
});

const page = () =>
  renderToStaticMarkup(
    <RootLayout>
      <p>the page</p>
    </RootLayout>,
  );

/** Script types a browser runs (no type, or a JavaScript one); anything else is a data block. */
const RUN_TYPES = /^(|text\/javascript|application\/javascript|module)$/iu;

/** The text of every inline script in `markup` that a browser would run. */
function runnableInlineScripts(markup: string): string[] {
  const out: string[] = [];
  for (const m of markup.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)) {
    const attrs = m[1]!;
    if (/\ssrc=/u.test(attrs)) continue;
    const type = /\stype="([^"]*)"/u.exec(attrs)?.[1] ?? '';
    if (!RUN_TYPES.test(type.trim())) continue;
    out.push(m[2]!);
  }
  return out;
}

const sha256 = (text: string) =>
  `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

function scriptSrc(policy: string): string[] {
  const directive = policy
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith('script-src '));
  return directive!.split(/\s+/u);
}

const ROLLOUTS = ['', 'opt-in', 'default'] as const;

describe('the first-paint scripts run under the stricter policy by their hash', () => {
  it.each(ROLLOUTS)(
    'rollout "%s": every inline script the root layout runs is in script-src by hash',
    (rollout) => {
      vi.stubEnv('NEXT_PUBLIC_LIQUID_GLASS', rollout);
      const scripts = runnableInlineScripts(page());
      // The light/dark script always; the glass one only when the rollout is on.
      expect(scripts).toHaveLength(rollout === '' ? 1 : 2);
      for (const production of [true, false]) {
        const sources = scriptSrc(
          reportOnlyContentSecurityPolicy(supabaseOrigins(undefined), production, 'NONCE'),
        );
        for (const script of scripts)
          expect(sources, script.slice(0, 60)).toContain(sha256(script));
      }
    },
  );

  it('the policy carries exactly the hashes of those scripts, no stale one', () => {
    const wanted = new Set<string>();
    for (const rollout of ROLLOUTS) {
      vi.stubEnv('NEXT_PUBLIC_LIQUID_GLASS', rollout);
      for (const script of runnableInlineScripts(page())) wanted.add(sha256(script));
    }
    expect([...FIRST_PAINT_SCRIPT_HASHES].sort()).toEqual([...wanted].sort());
    const inPolicy = scriptSrc(
      reportOnlyContentSecurityPolicy(supabaseOrigins(undefined), true, 'NONCE'),
    ).filter((s) => s.startsWith("'sha256-"));
    expect(inPolicy.sort()).toEqual([...wanted].sort());
  });
});
