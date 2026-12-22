import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * resolvePortalContext() and the three reads that were answered as "no access"
 * when they FAILED (docket N87, Fable finding F1 on PR 1048).
 *
 * supabase-js resolves a failed read as `{ data: null, error }`, the same shape
 * as an empty result, and auth.getUser() answers `{ data: { user: null },
 * error }` for an unreachable Auth as well as for a signed-out visitor. Each of
 * the three reads here (the sign-in check, the customer mapping, the
 * organization row) must tell the two apart:
 *   - an EMPTY result is an answer: null (not a portal user);
 *   - a FAILED read throws ModulesUnavailableError (the try-again state), and
 *     never opens a context, never stamps accepted_at.
 *
 * Made-up people and organizations only.
 */

const ORG = 'aaaaaaaa-1111-4111-8111-111111111111';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';
const USER = '11111111-2222-4333-8444-555555555555';

type Answer = { data: unknown; error: unknown };

const MAPPING_ROW = {
  customer_id: CUSTOMER,
  email: 'buyer@example.test',
  accepted_at: null,
  invited_at: '2026-09-01T00:00:00Z',
  customer: {
    id: CUSTOMER,
    name: 'Example Customer',
    status: 'active',
    organization_id: ORG,
    price_list_id: null,
  },
};
const ORG_ROW = { name: 'Example Supplier', logo_url: null, plan: null, access_tier: 'business' };

const state = vi.hoisted(() => ({
  user: { data: { user: null }, error: null } as Answer,
  mappings: { data: [], error: null } as Answer,
  org: { data: null, error: null } as Answer,
  updates: [] as string[],
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => state.user } }),
}));
vi.mock('@/lib/auth/account-status', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/account-status')>()),
  loadAccountStatus: async () => 'active',
}));
vi.mock('@/lib/auth/step-up-gate', () => ({ stepUpIsOwedByUser: async () => false }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/server/services/returns', () => ({
  pendingReturnQuantitiesByLine: vi.fn(async () => new Map<string, number>()),
}));
vi.mock('@/server/services/returns-requester', () => ({
  trackingRowsForOrders: vi.fn(async () => new Map()),
}));

function table(name: string, single: Answer, list: Answer) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  // Re-pinned by fix/portal-opens-the-first-accepted-customer: the reads are ordered, bounded and batched, so the stub answers order, limit and in with lists.
  for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit']) q[m] = self;
  q.update = () => {
    state.updates.push(name);
    return q;
  };
  q.maybeSingle = async () => single;
  q.then = (resolve: (v: unknown) => unknown) => Promise.resolve(list).then(resolve);
  return q;
}

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (name: string) => {
      if (name === 'customer_users')
        return table(name, { data: null, error: null }, state.mappings);
      if (name === 'organization_modules') {
        return table(
          name,
          { data: { module_id: 'b2b_portal', settings: null }, error: null },
          { data: [{ organization_id: ORG, module_id: 'b2b_portal', settings: null }], error: null },
        );
      }
      if (name === 'organizations')
        return table(name, state.org, {
          data: state.org.data ? [{ id: ORG, ...(state.org.data as object) }] : [],
          error: state.org.error,
        });
      return table(name, { data: null, error: null }, { data: [], error: null });
    },
  }),
}));

import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from '@supabase/supabase-js';

import { ModulesUnavailableError } from '@/lib/modules/module-state';

import { resolvePortalContext } from './portal';

const SIGNED_IN: Answer = { data: { user: { id: USER, factors: [] } }, error: null };
const FAILED: Answer = { data: null, error: { message: 'upstream timeout', code: '57014' } };

let consoleError: ReturnType<typeof vi.spyOn>;

/** The one console.error call is exactly the tag and the code, and no argument carries the message. */
function expectLoggedOnly(tag: string, code: string) {
  expect(consoleError).toHaveBeenCalledTimes(1);
  expect(consoleError).toHaveBeenCalledWith(tag, code);
  for (const arg of consoleError.mock.calls[0]!)
    expect(String(arg)).not.toContain('upstream timeout');
}

beforeEach(() => {
  state.user = SIGNED_IN;
  state.mappings = { data: [MAPPING_ROW], error: null };
  state.org = { data: ORG_ROW, error: null };
  state.updates = [];
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('resolvePortalContext: the sign-in check', () => {
  it.each([
    ['session missing, no status (matched by name)', { name: 'AuthSessionMissingError' }],
    ['session missing (the real class)', new AuthSessionMissingError()],
  ])('a signed-out visitor: %s is an answer: null', async (_label, error) => {
    state.user = { data: { user: null }, error };
    expect(await resolvePortalContext()).toBeNull();
  });

  it('no user and no error is an answer: null', async () => {
    state.user = { data: { user: null }, error: null };
    expect(await resolvePortalContext()).toBeNull();
  });

  it.each([
    ['an expired or refused token (401)', new AuthApiError('bad token', 401, 'bad_jwt')],
    ['a token Auth rejects (403 bad_jwt)', new AuthApiError('bad token', 403, 'bad_jwt')],
    [
      'a dead refresh token (400)',
      new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found'),
    ],
  ])('%s is an answer: null', async (_label, error) => {
    state.user = { data: { user: null }, error };
    expect(await resolvePortalContext()).toBeNull();
  });

  it.each([
    ['Auth unreachable (retryable fetch)', new AuthRetryableFetchError('fetch failed', 0)],
    ['Auth answered 503', new AuthRetryableFetchError('unavailable', 503)],
    ['Auth rate limit (429)', new AuthApiError('rate limited', 429, 'over_request_rate_limit')],
    ['an answer that is not JSON (no status)', new AuthUnknownError('not json', new Error('x'))],
  ])('%s throws the try-again error and opens nothing', async (_label, error) => {
    state.user = { data: { user: null }, error };
    await expect(resolvePortalContext()).rejects.toBeInstanceOf(ModulesUnavailableError);
    expect(state.updates).toEqual([]);
  });

  it('the sign-in failure logs the class name only, never the message', async () => {
    state.user = {
      data: { user: null },
      error: new AuthUnknownError('upstream timeout', new Error('x')),
    };
    await expect(resolvePortalContext()).rejects.toBeInstanceOf(ModulesUnavailableError);
    expectLoggedOnly('[portal] sign-in check unreadable:', 'AuthUnknownError');
  });
});

describe('resolvePortalContext: the customer mapping read', () => {
  it('an empty result is an answer: null, nothing stamped', async () => {
    state.mappings = { data: [], error: null };
    expect(await resolvePortalContext()).toBeNull();
    expect(state.updates).toEqual([]);
  });

  it('a failed read throws the try-again error, never null, nothing stamped', async () => {
    state.mappings = FAILED;
    await expect(resolvePortalContext()).rejects.toBeInstanceOf(ModulesUnavailableError);
    expect(state.updates).toEqual([]);
    expectLoggedOnly('[portal] customer mapping unreadable:', '57014');
  });

  it('a failed read that also carries rows opens nothing', async () => {
    state.mappings = { data: [MAPPING_ROW], error: { message: 'partial', code: '57014' } };
    await expect(resolvePortalContext()).rejects.toBeInstanceOf(ModulesUnavailableError);
    expect(state.updates).toEqual([]);
  });
});

describe('resolvePortalContext: the organization read', () => {
  it('an empty result (no organization row) is an answer: null (the plan gate refuses)', async () => {
    state.org = { data: null, error: null };
    expect(await resolvePortalContext()).toBeNull();
    expect(state.updates).toEqual([]);
  });

  it('a failed read throws the try-again error, never null, nothing stamped', async () => {
    state.org = FAILED;
    await expect(resolvePortalContext()).rejects.toBeInstanceOf(ModulesUnavailableError);
    expect(state.updates).toEqual([]);
    expectLoggedOnly('[portal] organization unreadable:', '57014');
  });

  it('a readable organization on a plan that allows the portal opens the context', async () => {
    expect(await resolvePortalContext()).toMatchObject({
      customerId: CUSTOMER,
      organizationId: ORG,
    });
    // Re-pinned by fix/portal-invite-opens-its-workspace-web: a visit opens the person's only mapping and stores no acceptance.
    expect(state.updates).toEqual([]);
  });
});
