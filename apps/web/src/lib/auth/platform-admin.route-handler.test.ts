import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: checkPlatformAdminInRouteHandler() is the console's
 * one-tap rule for a cookie route under /api (review R2-M1), read from the
 * request's own cookie session ONLY: the verified email on the allowlist (no
 * bridge-named factor), that account's verified claims at aal2 outright, the
 * account not disabled, no recorded bridge.
 *
 * It never asks the page-style session (getServerSession, requireSession),
 * which starts from the proxy's identity header: on /api the proxy never sets
 * it, so it is absent or written by the client. Here those two are stand-ins
 * that FAIL the test if called, and headers() carries an identity header the
 * client forged to name the admin: it changes nothing.
 *
 * Every refusal is the same frozen value; nothing throws or redirects. The
 * same real cookie sessions as platform-admin.console-read.test.ts (the
 * fixture's ES256 keys and Auth server).
 */

const h = vi.hoisted(() => ({
  bridge: { data: null, error: null } as { data: unknown; error: unknown },
  bridgeReads: 0,
  profile: { disabled_at: null } as { disabled_at: string | null } | 'error',
  headers: new Headers(),
  pageSessionAsked: 0,
}));

let jar = new Map<string, string>();
vi.mock('next/headers', async () => {
  const { cookieStoreOver } = await import('@/test/auth-session-fixture');
  return { cookies: async () => cookieStoreOver(jar), headers: async () => h.headers };
});
vi.mock('@/lib/env', async () => {
  const f = await import('@/test/auth-session-fixture');
  return {
    env: {
      NEXT_PUBLIC_SUPABASE_URL: f.FIXTURE_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: f.FIXTURE_ANON_KEY,
      STOCKPILOT_PLATFORM_ADMIN_EMAILS: f.FIXTURE_EMAIL,
    },
  };
});
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            h.bridgeReads += 1;
            return h.bridge;
          },
        }),
      }),
    }),
  }),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock('./session', () => {
  const asked = () => {
    h.pageSessionAsked += 1;
    throw new Error('the page-style session was asked');
  };
  return { requireSession: vi.fn(asked), getServerSession: vi.fn(asked) };
});

import {
  FIXTURE_EMAIL,
  FIXTURE_SUPABASE_URL,
  FIXTURE_USER_ID,
  fakeAuthServer,
  makeSigningKey,
  sessionClaims,
  sessionCookies,
  signAccessToken,
  withEditedPayload,
  type FakeAuthServer,
  type SigningKey,
} from '@/test/auth-session-fixture';

import { PLATFORM_ROUTE_ADMIN_REFUSED, checkPlatformAdminInRouteHandler } from './platform-admin';

let projectKey: SigningKey;
let server: FakeAuthServer;
let extraFactor: Record<string, unknown> | null = null;
let restPaths: string[] = [];
let authDown = false;

beforeAll(async () => {
  projectKey = await makeSigningKey('project-kid-1');
});

beforeEach(() => {
  h.bridge = { data: null, error: null };
  h.bridgeReads = 0;
  h.profile = { disabled_at: null };
  h.headers = new Headers();
  h.pageSessionAsked = 0;
  extraFactor = null;
  restPaths = [];
  authDown = false;
  server = fakeAuthServer(projectKey);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(`${FIXTURE_SUPABASE_URL}/rest/v1/`)) {
      restPaths.push(new URL(url).pathname);
      if (h.profile === 'error') {
        return new Response(JSON.stringify({ code: '57014', message: 'canceling statement' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([h.profile]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (authDown) throw new TypeError('fetch failed');
    const res = await server.fetch(input as string, init);
    if (!url.endsWith('/user') || !extraFactor || res.status !== 200) return res;
    const body = (await res.json()) as { factors: unknown[] };
    body.factors = [...body.factors, extraFactor];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  jar = new Map();
});

afterEach(() => {
  vi.unstubAllGlobals();
  // The page-style session is never asked, whatever the case.
  expect(h.pageSessionAsked).toBe(0);
});

async function signIn(claims: Record<string, unknown>, token?: string) {
  jar = sessionCookies(token ?? (await signAccessToken(projectKey, claims)), claims);
}

/** An identity header the client wrote itself, naming the allowlisted admin. */
function forgeIdentityHeader() {
  h.headers = new Headers({
    'x-stockpilot-user-id': FIXTURE_USER_ID,
    'x-stockpilot-user-email': FIXTURE_EMAIL,
  });
}

async function expectRefused() {
  const answer = await checkPlatformAdminInRouteHandler();
  expect(answer).toBe(PLATFORM_ROUTE_ADMIN_REFUSED);
  expect(answer).toEqual({ ok: false });
}

describe("checkPlatformAdminInRouteHandler: the console's one-tap rule, from the cookie alone", () => {
  it('a verified aal2 session of an allowlisted account is served, with its verified id, and no identity header', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 6 * 60 * 60 }));
    await expect(checkPlatformAdminInRouteHandler()).resolves.toEqual({
      ok: true,
      verifiedUserId: FIXTURE_USER_ID,
    });
    // Its status was read on its own cookie client; the bridge table, last.
    expect(restPaths).toEqual(['/rest/v1/user_profiles']);
    expect(h.bridgeReads).toBe(1);
  });

  it('signed out is refused, also with a forged identity header naming the admin', async () => {
    await expectRefused();
    forgeIdentityHeader();
    await expectRefused();
    expect(h.bridgeReads).toBe(0);
  });

  it('an account not on the allowlist is refused at aal2, also when the header it forged names the admin', async () => {
    await signIn(
      sessionClaims({
        aal: 'aal2',
        totpAgeSeconds: 60,
        sub: '0c000000-0000-4000-8000-000000000009',
        email: 'member@example.test',
      }),
    );
    await expectRefused();
    forgeIdentityHeader();
    await expectRefused();
    expect(h.bridgeReads).toBe(0);
    expect(restPaths).toEqual([]);
  });

  it('the allowlisted account at aal1 is refused (it owes its code)', async () => {
    await signIn(sessionClaims({ aal: 'aal1' }));
    await expectRefused();
  });

  it('the allowlisted account with NO authenticator, on its password alone, is refused (aal2 outright)', async () => {
    server.unenrolledUsers.add(FIXTURE_USER_ID);
    await signIn(sessionClaims({ aal: 'aal1' }));
    await expectRefused();
  });

  it('a token edited to claim aal2 is refused', async () => {
    const real = await signAccessToken(projectKey, sessionClaims({ aal: 'aal1' }));
    const forged = sessionClaims({ aal: 'aal2', totpAgeSeconds: 10 });
    await signIn(forged, withEditedPayload(real, forged));
    await expectRefused();
  });

  it("a recorded bridge, a bridge table that cannot be read, and a factor with the bridge's name are refused", async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60 }));
    h.bridge = { data: { factor_id: 'f-1' }, error: null };
    await expectRefused();
    h.bridge = { data: null, error: { code: '57014', message: 'canceling statement' } };
    await expectRefused();
    h.bridge = { data: null, error: null };
    extraFactor = {
      id: 'bridge-1',
      factor_type: 'totp',
      status: 'verified',
      friendly_name: 'sp-passkey-bridge-0123456789ab',
    };
    await expectRefused();
  });

  it('a disabled account, or one whose status cannot be read, is refused', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60 }));
    h.profile = { disabled_at: '2026-11-01T00:00:00.000Z' };
    await expectRefused();
    h.profile = 'error';
    await expectRefused();
  });

  it('the Auth server unreachable is the same refusal: never a throw', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60 }));
    authDown = true;
    await expectRefused();
  });

  it('the refusal cannot be changed by a caller', () => {
    expect(Object.isFrozen(PLATFORM_ROUTE_ADMIN_REFUSED)).toBe(true);
    expect(Object.keys(PLATFORM_ROUTE_ADMIN_REFUSED)).toEqual(['ok']);
  });
});
