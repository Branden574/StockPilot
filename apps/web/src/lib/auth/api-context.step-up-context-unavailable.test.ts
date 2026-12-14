import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A route that answers before the authenticator code (allowStepUpPending: the
 * phone's sign-in note, its sign-out note, the client error report) needs the
 * request context from ONE database call, get_request_context. When that call
 * gives no usable answer for a session that still owes its code, the context
 * is not rebuilt from separate reads of the organization and override tables:
 * the request is marked like an auth server that gave no verdict, and the
 * route answers its retryable 503 `context_unavailable`
 * (server/lib/api-signed-out.ts). Every other session keeps the separate reads.
 */

const refs = vi.hoisted(() => ({ client: null as unknown }));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.test',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => refs.client }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => refs.client }));

import { verifiedSessionAuth } from '@/test/verified-session-stub';

import { apiRefusalOf } from './api-refusal';
import { withApiContext } from './api-context';

const USER = '99999999-9999-4999-8999-999999999999';
const ORG = 'aaaaaaaa-1111-4111-8111-111111111111';
const EMAIL = 'person@example.test';

const world = {
  factors: [] as Array<{ status: string }>,
  cookieAal: 'aal1' as 'aal1' | 'aal2' | null,
  /** How get_request_context answers. */
  rpc: 'error' as 'error' | 'ok',
  calls: [] as string[],
};

function table(single: unknown, list: unknown[] = []) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  for (const k of ['select', 'eq', 'is', 'not', 'in', 'limit', 'order']) q[k] = self;
  q.maybeSingle = async () => ({ data: single, error: null, status: 200 });
  q.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: list, error: null, status: 200 }).then(resolve);
  return q;
}
const row = (r: unknown) => table(r, r ? [r] : []);

function makeClient() {
  return {
    rpc: async (name: string) => {
      world.calls.push(`rpc:${name}`);
      if (world.rpc === 'error') return { data: null, error: { code: '57014', message: 'statement timeout' } };
      return {
        data: {
          user_id: USER,
          profile: { id: USER, email: EMAIL, full_name: null, avatar_url: null, default_organization_id: ORG, disabled_at: null },
          memberships: [
            {
              organization_id: ORG,
              role: 'staff',
              organization: {
                id: ORG,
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
            },
          ],
        },
        error: null,
      };
    },
    from: (name: string) => {
      world.calls.push(`from:${name}`);
      if (name === 'user_profiles') return row({ id: USER, default_organization_id: ORG, disabled_at: null });
      if (name === 'organization_members') return row({ organization_id: ORG, role: 'staff' });
      if (name === 'organizations') return table({ mfa_policy: 'optional', all_modules_comp: false }, []);
      return table(null, []);
    },
    auth: {
      getUser: async () => {
        world.calls.push('auth:getUser');
        return { data: { user: { id: USER, email: EMAIL, factors: world.factors } }, error: null };
      },
      ...verifiedSessionAuth(
        () => ({ sub: USER, aal: world.cookieAal, read: 'answer' as const }),
        () => {},
      ),
    },
  };
}

function jwt(aal?: 'aal1' | 'aal2'): string {
  const seg = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${seg({ alg: 'HS256', typ: 'JWT' })}.${seg({ sub: USER, email: EMAIL, ...(aal ? { aal } : {}) })}.sig`;
}
const bearer = (aal: 'aal1' | 'aal2') =>
  new Request('https://app.test/api/v1/auth/signed-out', {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt(aal)}`, 'x-organization-id': ORG },
  });
const cookie = () =>
  new Request('https://app.test/api/v1/me/releases', {
    headers: { cookie: 'sb-example-auth-token=cookie-value-not-for-logs' },
  });

const VERIFIED = [{ status: 'verified' }];
const legacyReads = () => world.calls.filter((c) => c.startsWith('from:'));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  delete process.env.REQUEST_CONTEXT_RPC;
  world.factors = [];
  world.cookieAal = 'aal1';
  world.rpc = 'error';
  world.calls = [];
  refs.client = makeClient();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.REQUEST_CONTEXT_RPC;
});

describe('a session that owes its code, when get_request_context gives no answer', () => {
  it.each([
    ['bearer', () => bearer('aal1')],
    ['cookie', () => cookie()],
  ] as const)('marks the request as context unavailable and reads no table (%s)', async (_kind, make) => {
    world.factors = VERIFIED;
    const req = make();
    expect(await withApiContext(req, { allowStepUpPending: true })).toBeNull();
    expect(apiRefusalOf(req)).toBe('auth_unavailable');
    expect(legacyReads()).toEqual([]);
  });

  it('with the function switched off the answer is the same', async () => {
    process.env.REQUEST_CONTEXT_RPC = 'off';
    world.factors = VERIFIED;
    const req = bearer('aal1');
    expect(await withApiContext(req, { allowStepUpPending: true })).toBeNull();
    expect(apiRefusalOf(req)).toBe('auth_unavailable');
    expect(legacyReads()).toEqual([]);
  });

  it.each([
    ['no factor', () => []],
    ['an unverified factor only', () => [{ status: 'unverified' }]],
  ] as const)('%s keeps the separate reads and a context', async (_name, factors) => {
    world.factors = factors();
    const req = bearer('aal1');
    const ctx = await withApiContext(req, { allowStepUpPending: true });
    expect(ctx).not.toBeNull();
    expect(apiRefusalOf(req)).toBeNull();
    expect(legacyReads().length).toBeGreaterThan(0);
  });

  it('an aal2 session keeps the separate reads and a context', async () => {
    world.factors = VERIFIED;
    const req = bearer('aal2');
    const ctx = await withApiContext(req, { allowStepUpPending: true });
    expect(ctx).not.toBeNull();
    expect(apiRefusalOf(req)).toBeNull();
    expect(legacyReads().length).toBeGreaterThan(0);
  });

  it('when the function answers, the context is the same as before', async () => {
    world.factors = VERIFIED;
    world.rpc = 'ok';
    const req = bearer('aal1');
    const ctx = await withApiContext(req, { allowStepUpPending: true });
    expect(ctx?.mfaSatisfied).toBe(false);
    expect(apiRefusalOf(req)).toBeNull();
    expect(legacyReads()).toEqual([]);
  });
});
