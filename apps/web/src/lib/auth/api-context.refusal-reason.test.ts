import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The two nulls withApiContext marks on the request (lib/auth/api-refusal.ts),
 * and every other null it leaves unmarked, read through the answer a route
 * gives with signedOutAnswer (server/lib/api-signed-out.ts):
 *
 *   - `account_disabled`: the auth server verified the identity and its
 *     account is disabled. The route's own 401 body plus
 *     `reason: 'account_disabled'`, on both paths and from both sources of the
 *     context (the one-round-trip bundle and the separate reads).
 *   - `auth_unavailable`: the auth server gave no verdict on a token that may
 *     be good. A retryable 503 instead of the 401.
 *   - anything else: exactly the 401 the route has always answered.
 */

const refs = vi.hoisted(() => ({ client: null as unknown }));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => refs.client }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => refs.client }));

import { CONTEXT_UNAVAILABLE_COPY } from '@stockpilot/core';

import { signedOutAnswer } from '@/server/lib/api-signed-out';
import { verifiedSessionAuth } from '@/test/verified-session-stub';

import { withApiContext } from './api-context';
import { apiRefusalOf } from './api-refusal';

const USER = '99999999-9999-9999-9999-999999999999';
const ORG_A = 'aaaaaaaa-1111-1111-1111-111111111111';
const ORG_B = 'bbbbbbbb-2222-2222-2222-222222222222';
const DISABLED_AT = '2026-11-30T00:00:00Z';

/** auth-js's errors, as getUser returns them beside a null user. */
const authErrors = {
  network: { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' },
  gateway: { name: 'AuthRetryableFetchError', status: 503, message: 'HTTP 503' },
  server: { name: 'AuthApiError', status: 505, code: undefined, message: 'x' },
  rateLimited: { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit', message: 'x' },
  badJwt: { name: 'AuthApiError', status: 401, code: 'bad_jwt', message: 'invalid JWT' },
  expired: { name: 'AuthApiError', status: 403, code: 'bad_jwt', message: 'token is expired' },
  sessionGone: { name: 'AuthSessionMissingError', status: 400, message: 'Auth session missing!' },
  banned: { name: 'AuthApiError', status: 403, code: 'user_banned', message: 'x' },
  notJson: { name: 'AuthUnknownError', status: undefined, message: 'Unexpected token <' },
} as const;

const world = {
  user: { id: USER, factors: [] as Array<{ status: string }> } as {
    id: string;
    factors: Array<{ status: string }>;
  } | null,
  userError: null as unknown,
  disabledAt: null as string | null,
  /** The status read answers an error (an unreadable status). */
  statusUnreadable: false,
  /** Accepted memberships the caller's reads can see. */
  memberships: [ORG_A] as string[],
  /** The membership read throws (it did not answer). */
  membershipThrows: false,
  rpc: 'answer' as 'answer' | 'off',
  aal: 'aal2' as 'aal1' | 'aal2',
};

function table(single: unknown, list: unknown[] = [], error: unknown = null) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  for (const k of ['select', 'eq', 'is', 'not', 'in', 'limit', 'order']) q[k] = self;
  q.maybeSingle = async () => ({ data: error ? null : single, error, status: error ? 500 : 200 });
  q.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: error ? null : list, error, status: error ? 500 : 200 }).then(resolve);
  return q;
}

function rejecting() {
  const q: Record<string, unknown> = {};
  const self = () => q;
  for (const k of ['select', 'eq', 'is', 'not', 'in', 'limit', 'order']) q[k] = self;
  q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.reject(new TypeError('fetch failed')).then(resolve, reject);
  return q;
}

function bundleJson() {
  return {
    user_id: USER,
    profile: {
      id: USER,
      email: 'user@example.com',
      full_name: null,
      avatar_url: null,
      default_organization_id: null,
      disabled_at: world.disabledAt,
    },
    memberships: world.memberships.map((organization_id) => ({
      organization_id,
      role: 'staff',
      organization: {
        id: organization_id,
        name: 'Org',
        logo_url: null,
        terminology: null,
        mfa_policy: 'optional',
        timezone: null,
        nav_overrides: null,
        dashboard_layout: null,
        order_status_config: null,
        all_modules_comp: false,
        order_catalog_last_hide_at: null,
      },
      role_overrides: [],
      user_overrides: [],
      enabled_modules: [],
    })),
  };
}

function makeClient() {
  return {
    rpc: async () => ({ data: bundleJson(), error: null }),
    from: (name: string) => {
      if (name === 'user_profiles') {
        return table(
          { id: USER, default_organization_id: null, disabled_at: world.disabledAt },
          [],
          world.statusUnreadable ? { code: '57014', message: 'canceled' } : null,
        );
      }
      if (name === 'organization_members') {
        if (world.membershipThrows) return rejecting();
        // The read names an organization (`.eq('organization_id', id)`) or
        // asks for the oldest membership.
        let named: string | null = null;
        const q = table(null, []);
        q.eq = (column: string, value: string) => {
          if (column === 'organization_id') named = value;
          return q;
        };
        q.then = (resolve: (v: unknown) => unknown) => {
          const id =
            named === null ? world.memberships[0] : world.memberships.find((m) => m === named);
          return Promise.resolve({
            data: id ? [{ organization_id: id, role: 'staff' }] : [],
            error: null,
            status: 200,
          }).then(resolve);
        };
        return q;
      }
      if (name === 'organizations') {
        return table({ mfa_policy: 'optional', all_modules_comp: false });
      }
      return table(null, []);
    },
    auth: {
      getUser: async () => ({ data: { user: world.user }, error: world.userError }),
      ...verifiedSessionAuth(() => ({ sub: USER, aal: world.aal })),
    },
  };
}

/** A token of the access token's shape: its `exp` this many seconds from now. */
function token(expInSeconds = 3600, aal: string = world.aal): string {
  const payload = { sub: USER, aal, exp: Math.floor(Date.now() / 1000) + expInSeconds };
  return `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2ln`;
}

const bearer = (tok: string = token(), headers: Record<string, string> = {}) =>
  new Request('https://app.test/api/v1/me/permissions', {
    headers: { authorization: `Bearer ${tok}`, 'x-organization-id': ORG_A, ...headers },
  });
const cookie = (init: RequestInit & { headers?: Record<string, string> } = {}) =>
  new Request('https://app.test/api/v1/me/permissions', {
    ...init,
    headers: { cookie: 'sb-example-auth-token=abc', ...(init.headers ?? {}) },
  });

/** The route's null-context answer, as me/permissions gives it. */
async function answerOf(req: Request) {
  const res = signedOutAnswer(req, { error: 'unauthorized' });
  return {
    status: res.status,
    body: await res.json(),
    retryAfter: res.headers.get('retry-after'),
    cacheControl: res.headers.get('cache-control'),
  };
}

const PLAIN_401 = {
  status: 401,
  body: { error: 'unauthorized' },
  retryAfter: null,
  cacheControl: null,
};
const DISABLED_401 = {
  status: 401,
  body: { error: 'unauthorized', reason: 'account_disabled' },
  retryAfter: null,
  cacheControl: null,
};
const COULD_NOT_CHECK_503 = {
  status: 503,
  body: {
    error: 'check_failed',
    message: CONTEXT_UNAVAILABLE_COPY,
    details: { reason: 'context_unavailable', retryable: true },
  },
  retryAfter: '5',
  cacheControl: 'no-store',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  delete process.env.REQUEST_CONTEXT_RPC;
  world.user = { id: USER, factors: [] };
  world.userError = null;
  world.disabledAt = null;
  world.statusUnreadable = false;
  world.memberships = [ORG_A];
  world.membershipThrows = false;
  world.aal = 'aal2';
  refs.client = makeClient();
});

describe('a verified identity whose account is disabled: the 401 says so', () => {
  it.each([
    ['the bundle', 'answer'],
    ['the separate reads', 'off'],
  ] as const)('bearer, through %s', async (_label, rpc) => {
    if (rpc === 'off') process.env.REQUEST_CONTEXT_RPC = 'off';
    world.disabledAt = DISABLED_AT;
    const req = bearer();

    expect(await withApiContext(req)).toBeNull();
    expect(apiRefusalOf(req)).toBe('account_disabled');
    expect(await answerOf(req)).toEqual(DISABLED_401);
  });

  it.each([
    ['the bundle', 'answer'],
    ['the separate reads', 'off'],
  ] as const)('cookie session, through %s', async (_label, rpc) => {
    if (rpc === 'off') process.env.REQUEST_CONTEXT_RPC = 'off';
    world.disabledAt = DISABLED_AT;
    const req = cookie();

    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(DISABLED_401);
  });

  // The membership policies refuse a disabled account (migration 0310), so
  // its membership reads answer "none"; the status still decides.
  it('separate reads: the membership reads answer none', async () => {
    process.env.REQUEST_CONTEXT_RPC = 'off';
    world.disabledAt = DISABLED_AT;
    world.memberships = [];
    const req = bearer();

    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(DISABLED_401);
  });

  it('separate reads: the membership read did not answer', async () => {
    process.env.REQUEST_CONTEXT_RPC = 'off';
    world.disabledAt = DISABLED_AT;
    world.membershipThrows = true;
    const req = bearer();

    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(DISABLED_401);
  });

  it('a requested organization the account is not a member of', async () => {
    world.disabledAt = DISABLED_AT;
    const req = bearer(token(), { 'x-organization-id': ORG_B });

    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(DISABLED_401);
  });

  it('a text body stays as it was', async () => {
    world.disabledAt = DISABLED_AT;
    const req = bearer();
    await withApiContext(req);

    const res = signedOutAnswer(req, 'unauthenticated');
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('unauthenticated');
  });
});

describe('every other null keeps the 401 it always had', () => {
  it('no token and no session cookie', async () => {
    const req = new Request('https://app.test/api/v1/me/permissions');
    expect(await withApiContext(req)).toBeNull();
    expect(apiRefusalOf(req)).toBeNull();
    expect(await answerOf(req)).toEqual(PLAIN_401);
  });

  it.each([
    ['a token the auth server refused', authErrors.badJwt],
    ['an expired token', authErrors.expired],
    [
      'a session that no longer exists (signed out, or revoked by a disable)',
      authErrors.sessionGone,
    ],
    ['a banned account', authErrors.banned],
    ['an answer that was not the auth server JSON', authErrors.notJson],
  ])('bearer: %s', async (_label, error) => {
    world.disabledAt = DISABLED_AT; // never read: the token was not verified
    world.user = null;
    world.userError = error;
    const req = bearer();

    expect(await withApiContext(req)).toBeNull();
    expect(apiRefusalOf(req)).toBeNull();
    expect(await answerOf(req)).toEqual(PLAIN_401);
  });

  it('cookie: no user and no error', async () => {
    world.user = null;
    const req = cookie();
    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(PLAIN_401);
  });

  it.each([
    ['the bundle', 'answer'],
    ['the separate reads', 'off'],
  ] as const)(
    'an active account asking for an organization it is not in, through %s',
    async (_l, rpc) => {
      if (rpc === 'off') process.env.REQUEST_CONTEXT_RPC = 'off';
      const req = bearer(token(), { 'x-organization-id': ORG_B });
      expect(await withApiContext(req)).toBeNull();
      expect(await answerOf(req)).toEqual(PLAIN_401);
    },
  );

  it('separate reads: an unreadable status with no membership stays the plain null', async () => {
    process.env.REQUEST_CONTEXT_RPC = 'off';
    world.statusUnreadable = true;
    world.memberships = [];
    const req = bearer();
    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(PLAIN_401);
  });

  it('a session that still owes its authenticator code, even on a disabled account', async () => {
    world.user = { id: USER, factors: [{ status: 'verified' }] };
    world.aal = 'aal1';
    world.disabledAt = DISABLED_AT;
    const req = bearer(token(3600, 'aal1'));
    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(PLAIN_401);
  });

  it('a cookie write sent from another site', async () => {
    world.disabledAt = DISABLED_AT;
    const req = cookie({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } });
    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(PLAIN_401);
  });

  it('a context: no mark', async () => {
    const req = bearer();
    expect(await withApiContext(req)).not.toBeNull();
    expect(apiRefusalOf(req)).toBeNull();
  });
});

describe('the auth server gave no verdict: a retryable 503, never the 401', () => {
  it.each([
    ['a network failure or timeout', authErrors.network],
    ['a gateway 503', authErrors.gateway],
    ['a server error outside auth-js retry list', authErrors.server],
    ['a rate limit', authErrors.rateLimited],
  ])('bearer: %s', async (_label, error) => {
    world.user = null;
    world.userError = error;
    const req = bearer();

    expect(await withApiContext(req)).toBeNull();
    expect(apiRefusalOf(req)).toBe('auth_unavailable');
    expect(await answerOf(req)).toEqual(COULD_NOT_CHECK_503);
  });

  it('cookie session: a network failure', async () => {
    world.user = null;
    world.userError = authErrors.network;
    const req = cookie();
    expect(await withApiContext(req)).toBeNull();
    expect(await answerOf(req)).toEqual(COULD_NOT_CHECK_503);
  });

  it.each([
    ['an expired token', () => token(-60)],
    [
      'a token with no expiry',
      () => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from('{"sub":"x"}').toString('base64url')}.c2ln`,
    ],
    ['a malformed token', () => 'not-a-token'],
    ['a token that does not decode', () => 'a.b.c'],
  ])('bearer: %s keeps its 401 even then', async (_label, make) => {
    world.user = null;
    world.userError = authErrors.network;
    const req = bearer(make());

    expect(await withApiContext(req)).toBeNull();
    expect(apiRefusalOf(req)).toBeNull();
    expect(await answerOf(req)).toEqual(PLAIN_401);
  });

  it('a mark never carries over: the same request judged again answers its own null', async () => {
    world.user = null;
    world.userError = authErrors.network;
    const req = bearer(token(), { 'x-organization-id': ORG_B });
    await withApiContext(req);
    expect(apiRefusalOf(req)).toBe('auth_unavailable');

    world.user = { id: USER, factors: [] };
    world.userError = null;
    expect(await withApiContext(req)).toBeNull();
    expect(apiRefusalOf(req)).toBeNull();
    expect(await answerOf(req)).toEqual(PLAIN_401);
  });

  it('another request object is never marked', async () => {
    world.user = null;
    world.userError = authErrors.network;
    const req = bearer();
    await withApiContext(req);
    const other = bearer();
    expect(apiRefusalOf(other)).toBeNull();
    expect(await answerOf(other)).toEqual(PLAIN_401);
  });
});
