// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTO_RESPONSE_OFF_HEADER, AUTO_RESPONSE_WORDS } from '@stockpilot/core';

/**
 * POST /api/platform/auto-response/off through the REAL gate (review R2-M1):
 * the route, the press, lib/auth/platform-admin, lib/auth/session,
 * lib/auth/api-context and the cookie client are all the real modules. Only
 * the outside is faked: the Auth server (the fixture's ES256 keys), the cookie
 * jar, PostgREST's answer for the account's status, the service client (the
 * bridge table and the setter) and the error reporter.
 *
 * Pinned: a route under /api gets no identity header from the proxy, so the
 * gate reads the cookie session alone. Every case runs with NO identity header
 * (what the proxy leaves a route under /api) and again with one the client
 * FORGED to name the platform admin: the forged header changes no answer.
 * Allowed: the allowlisted admin at aal2, and the same admin while acting as
 * an organization. Refused: no cookie, a member, an organization's admin, the
 * admin at aal1, the admin with no authenticator, a bridge holder, a disabled
 * or unreadable account. Made-up people only.
 */

const W = AUTO_RESPONSE_WORDS;
const ADMIN_EMAIL = 'console-admin@example.test';
const ADMIN = '0b000000-0000-4000-8000-000000000001';
const MEMBER = '0b000000-0000-4000-8000-000000000002';
const ORG_ADMIN = '0b000000-0000-4000-8000-000000000003';

type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => ({
  /** What next/headers' headers() answers: the request's own headers. */
  headers: new Headers(),
  bridge: { data: null, error: null } as { data: unknown; error: unknown },
  /** The account's status row as PostgREST answers it, or a read error. */
  profile: { disabled_at: null } as { disabled_at: string | null } | 'error',
  rpc: vi.fn<(name: string, args: unknown) => Promise<Answer>>(),
  reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  /** Every request to PostgREST, by path. */
  rest: [] as string[],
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
      STOCKPILOT_PLATFORM_ADMIN_EMAILS: 'console-admin@example.test',
    },
  };
});
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => h.bridge }) }),
    }),
    rpc: (name: string, args: unknown) => ({ abortSignal: () => h.rpc(name, args) }),
  }),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import {
  FIXTURE_SUPABASE_URL,
  fakeAuthServer,
  makeSigningKey,
  sessionClaims,
  sessionCookies,
  signAccessToken,
  type FakeAuthServer,
  type SigningKey,
} from '@/test/auth-session-fixture';

import { POST } from './route';

let projectKey: SigningKey;
let server: FakeAuthServer;
let extraFactor: Record<string, unknown> | null = null;

beforeAll(async () => {
  projectKey = await makeSigningKey('project-kid-1');
});

beforeEach(() => {
  jar = new Map();
  h.headers = new Headers();
  h.bridge = { data: null, error: null };
  h.profile = { disabled_at: null };
  h.rest = [];
  h.rpc.mockReset();
  h.rpc.mockResolvedValue({ data: { changed: true, refused: null }, error: null });
  h.reportError.mockClear();
  extraFactor = null;
  server = fakeAuthServer(projectKey);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(`${FIXTURE_SUPABASE_URL}/rest/v1/`)) {
      const path = new URL(url).pathname;
      h.rest.push(path);
      if (path !== '/rest/v1/user_profiles') {
        return new Response(JSON.stringify({ message: `not expected: ${path}` }), { status: 500 });
      }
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
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Sign the cookie jar in as `sub` with `email`, at `aal`. */
async function signIn(sub: string, email: string, aal: 'aal1' | 'aal2') {
  const claims = sessionClaims({
    sub,
    email,
    aal,
    ...(aal === 'aal2' ? { totpAgeSeconds: 6 * 60 * 60 } : {}),
  });
  jar = sessionCookies(await signAccessToken(projectKey, claims), claims);
}

type Identity = 'absent' | 'forged';

/**
 * The press as the page sends it: same origin, the route's header, no body.
 * `identity` 'forged' adds the proxy's identity headers, written by the client
 * to name the platform admin (the proxy never runs on /api, so nothing strips
 * them); next/headers answers the same headers the request carries.
 */
function press(identity: Identity): Request {
  const headers: Record<string, string> = {
    'sec-fetch-site': 'same-origin',
    origin: 'https://app.example.test',
    [AUTO_RESPONSE_OFF_HEADER]: '1',
  };
  if (identity === 'forged') {
    headers['x-stockpilot-user-id'] = ADMIN;
    headers['x-stockpilot-user-email'] = ADMIN_EMAIL;
  }
  const req = new Request('https://app.example.test/api/platform/auto-response/off', {
    method: 'POST',
    headers,
  });
  h.headers = new Headers(req.headers);
  return req;
}

async function answer(identity: Identity) {
  const res = await POST(press(identity));
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  return (await res.json()) as Record<string, unknown>;
}

const REFUSED = { ok: false, reason: 'refused', message: W.offRefused };
const DONE = { ok: true, changed: true, message: W.turnAllOffDone };

/** The setter was called once, as `actor`, in the safe direction only. */
function expectTurnedOffAs(actor: string) {
  expect(h.rpc).toHaveBeenCalledTimes(1);
  expect(h.rpc).toHaveBeenCalledWith(
    'platform_auto_response_set',
    expect.objectContaining({
      p_actor_user_id: actor,
      p_name: 'all_off',
      p_value: true,
      p_step_up_at: null,
    }),
  );
}

/** Nothing about the page-style session was read: no request context, no membership. */
function expectNoPageSessionRead() {
  expect(h.rest.filter((p) => p !== '/rest/v1/user_profiles')).toEqual([]);
}

describe.each<Identity>(['absent', 'forged'])(
  'the real gate, with the identity header %s',
  (identity) => {
    it('the allowlisted platform admin at aal2 turns all automatic response off, as itself', async () => {
      await signIn(ADMIN, ADMIN_EMAIL, 'aal2');
      expect(await answer(identity)).toEqual(DONE);
      expectTurnedOffAs(ADMIN);
      expectNoPageSessionRead();
      // The account's status was read from its own cookie session.
      expect(h.rest).toEqual(['/rest/v1/user_profiles']);
    });

    it('an act-as seat: the admin acting as an organization is still its own cookie session, and acts as itself', async () => {
      // Acting as an organization is a temporary owner seat there
      // (server/services/platform/impersonation.ts); the cookie session stays
      // the admin's own, and the gate reads no membership.
      await signIn(ADMIN, ADMIN_EMAIL, 'aal2');
      expect(await answer(identity)).toEqual(DONE);
      expectTurnedOffAs(ADMIN);
      expectNoPageSessionRead();
    });

    it('no cookie is refused', async () => {
      expect(await answer(identity)).toEqual(REFUSED);
      expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a member is refused', async () => {
      await signIn(MEMBER, 'member@example.test', 'aal2');
      expect(await answer(identity)).toEqual(REFUSED);
      expect(h.rpc).not.toHaveBeenCalled();
    });

    it("an organization's admin is refused", async () => {
      await signIn(ORG_ADMIN, 'org-admin@example.test', 'aal2');
      expect(await answer(identity)).toEqual(REFUSED);
      expect(h.rpc).not.toHaveBeenCalled();
    });

    it('the platform admin at aal1 is refused (it owes its code)', async () => {
      await signIn(ADMIN, ADMIN_EMAIL, 'aal1');
      expect(await answer(identity)).toEqual(REFUSED);
      expect(h.rpc).not.toHaveBeenCalled();
    });

    it('the platform admin with no authenticator, on its password alone, is refused', async () => {
      server.unenrolledUsers.add(ADMIN);
      await signIn(ADMIN, ADMIN_EMAIL, 'aal1');
      expect(await answer(identity)).toEqual(REFUSED);
      expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a bridge holder is refused: a recorded bridge, or a factor with the bridge name', async () => {
      await signIn(ADMIN, ADMIN_EMAIL, 'aal2');
      h.bridge = { data: { factor_id: 'f-1' }, error: null };
      expect(await answer(identity)).toEqual(REFUSED);
      h.bridge = { data: null, error: null };
      extraFactor = {
        id: 'bridge-1',
        factor_type: 'totp',
        status: 'verified',
        friendly_name: 'sp-passkey-bridge-0123456789ab',
      };
      expect(await answer(identity)).toEqual(REFUSED);
      expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a disabled account, or one whose status cannot be read, is refused', async () => {
      await signIn(ADMIN, ADMIN_EMAIL, 'aal2');
      h.profile = { disabled_at: '2026-11-01T00:00:00.000Z' };
      expect(await answer(identity)).toEqual(REFUSED);
      h.profile = 'error';
      expect(await answer(identity)).toEqual(REFUSED);
      expect(h.rpc).not.toHaveBeenCalled();
    });
  },
);

describe('the forged header is never believed', () => {
  it('a member who forges the admin id and email in the identity headers is refused, and nothing is set', async () => {
    await signIn(MEMBER, 'member@example.test', 'aal2');
    expect(h.headers.get('x-stockpilot-user-id')).toBeNull();
    const req = press('forged');
    expect(h.headers.get('x-stockpilot-user-id')).toBe(ADMIN);
    const res = await POST(req);
    expect(await res.json()).toEqual(REFUSED);
    expect(h.rpc).not.toHaveBeenCalled();
    expectNoPageSessionRead();
  });

  it('the admin, with a header forged to name a member, still acts as the cookie session says', async () => {
    await signIn(ADMIN, ADMIN_EMAIL, 'aal2');
    const req = new Request('https://app.example.test/api/platform/auto-response/off', {
      method: 'POST',
      headers: {
        'sec-fetch-site': 'same-origin',
        origin: 'https://app.example.test',
        [AUTO_RESPONSE_OFF_HEADER]: '1',
        'x-stockpilot-user-id': MEMBER,
        'x-stockpilot-user-email': 'member@example.test',
      },
    });
    h.headers = new Headers(req.headers);
    expect(await (await POST(req)).json()).toEqual(DONE);
    expectTurnedOffAs(ADMIN);
  });
});
