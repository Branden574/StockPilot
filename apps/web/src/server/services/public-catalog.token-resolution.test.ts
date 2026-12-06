import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * resolvePublicRequestToken: what a visitor of /r/<token> is answered, and
 * that nothing is kept between visitors.
 *
 * Three reads decide it: the link, its organization, and the organization's
 * public_requests module (an explicit enabled row). supabase-js resolves a
 * failed read as `{ data: null, error }`, the shape of "no row", so each
 * read's error is checked. What this file holds:
 *
 *   1. Within one request the page's metadata and the page share one lookup
 *      (React cache()); the next request reads again, so a link change shows
 *      on the very next request. Link pages do not use the shared data cache.
 *   2. A read that did not answer is PublicLinkUnavailableError (the page's
 *      error state with Try again), never "not found" and never "open", and
 *      the next request reads again.
 *
 * React's cache() memoizes only inside a server render; outside one (as in
 * this test runner) it calls straight through. The stand-in below has the
 * same two rules: one answer per argument within a request, nothing outside
 * one, and a new request starts empty.
 *
 * Made-up links and organizations only.
 */

const requestScope = vi.hoisted(() => ({
  current: null as Map<unknown, Map<string, unknown>> | null,
}));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    cache:
      <A extends unknown[], R>(fn: (...args: A) => R) =>
      (...args: A): R => {
        const scope = requestScope.current;
        if (!scope) return fn(...args);
        let answers = scope.get(fn);
        if (!answers) {
          answers = new Map();
          scope.set(fn, answers);
        }
        const key = JSON.stringify(args);
        if (!answers.has(key)) answers.set(key, fn(...args));
        return answers.get(key) as R;
      },
  };
});

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
const adminRef = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));

import { makeSupabaseStub, type SupabaseStub } from '@/test/supabase-mock';

import { PublicLinkUnavailableError, resolvePublicRequestToken } from './public-catalog';

const TOKEN = 'a-made-up-link-token-0001';
const ORG = { id: 'org-1', name: 'Org One', logo_url: null, public_request_blurb: null };
const LINK_ROW = {
  id: 'link-1',
  organization_id: 'org-1',
  name: 'General',
  instructions: null,
  active: true,
  expires_at: null,
  available_from: null,
  available_until: null,
  availability_display: 'none',
  books_enabled: true,
  items_enabled: true,
  include_public_pool: false,
  default_max_qty: null,
};
type Answer = { data: unknown; error: unknown };
const FAILED: Answer = { data: null, error: { message: 'upstream timeout', code: '57014' } };
const NO_ROW: Answer = { data: null, error: null };
const MODULE_ON: Answer = { data: { module_id: 'public_requests' }, error: null };

/** What the three reads answer from now on. */
function database(over: { link?: Answer; org?: Answer; module?: Answer } = {}): SupabaseStub {
  const stub = makeSupabaseStub({
    'public_request_links.select': (over.link ?? { data: LINK_ROW, error: null }) as never,
    'organizations.select': (over.org ?? { data: ORG, error: null }) as never,
    'organization_modules.select': (over.module ?? MODULE_ON) as never,
  });
  adminRef.current = stub.client;
  return stub;
}

/** One request: its own cache() scope, gone when it ends. */
async function request<T>(fn: () => Promise<T>): Promise<T> {
  requestScope.current = new Map();
  try {
    return await fn();
  } finally {
    requestScope.current = null;
  }
}

const resolve = () => request(() => resolvePublicRequestToken(TOKEN));

beforeEach(() => {
  requestScope.current = null;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('one lookup per request, nothing kept between requests', () => {
  it("the page's metadata and the page share one lookup within a request", async () => {
    const reads = database();
    const [forMetadata, forPage] = await request(async () => [
      await resolvePublicRequestToken(TOKEN),
      await resolvePublicRequestToken(TOKEN),
    ]);
    expect(forMetadata).toBe(forPage);
    expect(forPage?.link?.id).toBe('link-1');
    expect(reads.fromCalls).toEqual([
      'public_request_links',
      'organizations',
      'organization_modules',
    ]);
  });

  it('the next request reads again, so a link switched off shows at once', async () => {
    database();
    expect((await resolve())?.link?.active).toBe(true);

    const second = database({ link: { data: { ...LINK_ROW, active: false }, error: null } });
    expect((await resolve())?.link?.active).toBe(false);
    expect(second.fromCalls).toEqual([
      'public_request_links',
      'organizations',
      'organization_modules',
    ]);
  });

  it('a module switched off shows on the next request as "no such page"', async () => {
    database();
    expect(await resolve()).not.toBeNull();
    database({ module: NO_ROW });
    expect(await resolve()).toBeNull();
  });

  it('a new logo shows on the next request', async () => {
    database();
    expect((await resolve())?.org.logo_url).toBeNull();
    database({
      org: { data: { ...ORG, logo_url: 'https://example.test/logo-2.png' }, error: null },
    });
    expect((await resolve())?.org.logo_url).toBe('https://example.test/logo-2.png');
  });

  it('a token that names nothing is null', async () => {
    database({ link: NO_ROW, org: NO_ROW });
    expect(await resolve()).toBeNull();
  });

  it('an organization token with no links row resolves to the organization alone', async () => {
    database({ link: NO_ROW });
    expect(await resolve()).toEqual({ org: ORG, link: null });
  });

  it('the resolver is built on React cache(), not on the shared data cache', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const source = readFileSync(path.resolve(__dirname, 'public-catalog.ts'), 'utf8');
    expect(source).toMatch(/import \{ cache \} from 'react';/);
    expect(source).toMatch(/export const resolvePublicRequestToken = cache\(/);
    expect(source).not.toMatch(/from 'next\/cache'/);
  });
});

describe('a read that did not answer is the unavailable error, never an answer', () => {
  it.each([
    ['the link read', { link: FAILED }],
    ['the organization read', { org: FAILED }],
    ['the module read', { module: FAILED }],
    ['the organization-token read (no links row)', { link: NO_ROW, org: FAILED }],
    ['every read', { link: FAILED, org: FAILED, module: FAILED }],
  ] as Array<[string, { link?: Answer; org?: Answer; module?: Answer }]>)(
    '%s fails: the visitor gets the unavailable error, and the next request reads again',
    async (_name, failing) => {
      database(failing);
      await expect(resolve()).rejects.toBeInstanceOf(PublicLinkUnavailableError);

      database();
      expect((await resolve())?.link?.id).toBe('link-1');
    },
  );

  it('the link was open on one request and the module read fails on the next: unavailable, never the earlier answer', async () => {
    database();
    expect((await resolve())?.link?.active).toBe(true);
    database({ link: { data: { ...LINK_ROW, active: false }, error: null }, module: FAILED });
    await expect(resolve()).rejects.toBeInstanceOf(PublicLinkUnavailableError);
  });

  it("within one request the failure is shared: the page's metadata and the page see the same error", async () => {
    const reads = database({ module: FAILED });
    await request(async () => {
      await expect(resolvePublicRequestToken(TOKEN)).rejects.toBeInstanceOf(
        PublicLinkUnavailableError,
      );
      await expect(resolvePublicRequestToken(TOKEN)).rejects.toBeInstanceOf(
        PublicLinkUnavailableError,
      );
    });
    expect(reads.fromCalls).toEqual([
      'public_request_links',
      'organizations',
      'organization_modules',
    ]);
  });
});

describe('PublicLinkUnavailableError is a state an error boundary can name', () => {
  it('carries the link-unchecked digest, and is not Next control flow', async () => {
    const { LINK_UNCHECKED_DIGEST, knownErrorState } = await import('@/lib/known-error-states');
    const { isControlFlow } = await import('@/lib/control-flow');
    const error = new PublicLinkUnavailableError();
    expect(error.digest).toBe(LINK_UNCHECKED_DIGEST);
    expect(knownErrorState(error)?.body).toBe(
      "We couldn't check this link just now. This is usually temporary.",
    );
    expect(isControlFlow(error)).toBe(false);
  });
});

describe('nothing is left to expire when a link changes', () => {
  it('no code expires the old resolver tag, and the old tag constant is gone', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const src = (rel: string) => readFileSync(path.resolve(__dirname, '../..', rel), 'utf8');
    for (const rel of [
      'server/services/public-links.ts',
      'server/actions/profile.ts',
      'server/services/public-catalog.ts',
    ]) {
      expect(src(rel)).not.toMatch(/PUBLIC_TOKEN_RESOLVE_TAG|public-org-by-token/);
    }
  });
});
