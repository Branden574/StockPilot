import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerSession } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { audit } from '@/server/services/audit';
import { putConnectionSecret } from '@/server/connectors/secret-store';
import { exchangeCode } from '@/server/connectors/quickbooks/oauth';
import { reportError } from '@/lib/error-reporter';
import {
  FIXED_NOW,
  FRESH_STATE,
  MINUTE,
  SESSION_A,
  SESSION_B,
  connectionRows,
  digestOf,
  stateMadeAgo,
} from '@/test/oauth-state-fixture';
import { makeSupabaseStub, servedLikePostgrest, type MockCall, type QueryResult, type SupabaseStub } from '@/test/supabase-mock';
import {
  verifiedSessionAuth as stubSessionAuth,
  type StubbedCookieSession,
} from '@/test/verified-session-stub';

import { GET } from './route';

import type { Role } from '@stockpilot/core';

// Pin the base URL so we can assert exact redirect targets. The route reads
// env.NEXT_PUBLIC_APP_URL to build every redirect.
vi.mock('@/lib/env', () => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://app.example.com' },
}));

vi.mock('@/lib/auth/session', () => ({
  getServerSession: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(),
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(),
}));

vi.mock('@/server/services/audit', () => ({
  audit: vi.fn(),
}));

vi.mock('@/server/connectors/secret-store', () => ({
  putConnectionSecret: vi.fn(),
}));

vi.mock('@/server/connectors/quickbooks/oauth', () => ({
  exchangeCode: vi.fn(),
}));

// reportError must be inert in tests (the real one ships to a reporter).
vi.mock('@/lib/error-reporter', () => ({
  reportError: vi.fn(),
}));

const SETTINGS_PATH = '/dashboard/settings/integrations';
const CONNECTION_ID = '11111111-1111-1111-1111-111111111111';
const ORG_ID = '22222222-2222-2222-2222-222222222222';
const USER_ID = 'user-1';
const STATE = FRESH_STATE;
const REALM_ID = '9999999999';

// Re-pinned by S35: the session carries the id the connect started in, the row holds a digest.
const verifiedSessionAuth = (session: () => StubbedCookieSession) =>
  stubSessionAuth(() => ({ sessionId: SESSION_A, ...session() }));

/** The one org_connections table: a pending row the starter's digest is on. */
function startedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CONNECTION_ID,
    organization_id: ORG_ID,
    provider_id: 'quickbooks',
    status: 'pending',
    oauth_state: digestOf({ provider: 'quickbooks', userId: USER_ID }),
    secret_id: null,
    ...overrides,
  };
}
let table = connectionRows([startedRow()]);

function buildSession() {
  return {
    userId: USER_ID,
    email: 'admin@example.com',
    fullName: 'Admin',
    avatarUrl: null,
    defaultOrganizationId: ORG_ID,
  };
}

/**
 * Build the RLS-scoped user client. Defaults model the happy path:
 *  - the pending org_connections row matches the CSRF state,
 *  - the integrations module is enabled,
 *  - the caller is an admin (holds integrations:manage).
 * Override any key to exercise a specific gate.
 */
function userClient(
  overrides: Record<string, QueryResult | ((call: MockCall) => QueryResult)> = {},
  user: { id: string; factors?: Array<{ status: string }> } | null = { id: USER_ID },
) {
  const stub = makeSupabaseStub({
    'org_connections.select': servedLikePostgrest(() => table.rows),
    'organization_modules.select': {
      data: [{ module_id: 'integrations', enabled: true }],
      error: null,
    },
    // The comp flag, read beside the row. Not comped by default.
    'organizations.select': { data: [{ all_modules_comp: false }], error: null },
    // The organization's authenticator policy, read on its own (maybeSingle).
    // Optional by default, so the tests below that are not about the policy
    // keep the member they always had: an admin with no authenticator.
    'organizations.select.maybeSingle': { data: [{ mfa_policy: 'optional' }], error: null },
    'organization_members.select': {
      data: [{ role: 'admin' }],
      error: null,
    },
    // Permission overrides, read by the real loader (docket S19). None by
    // default, so the admin holds integrations:manage at its role default.
    'role_permission_overrides.select': { data: [], error: null },
    'user_permission_overrides.select': { data: [], error: null },
    // Account status (0308). Default = ACTIVE. Override to model a disabled
    // account or an unreadable status.
    'user_profiles.select': {
      data: [{ disabled_at: null }],
      error: null,
    },
    ...overrides,
  });
  // The route now validates the cookie session via supabase.auth.getUser()
  // (not the proxy-only getServerSession header). Pin it to the test user, or
  // null to model "not signed in".
  stub.client.auth.getUser = vi.fn(async () => ({ data: { user }, error: null }));
  Object.assign(stub.client.auth, verifiedSessionAuth(() => ({ sub: user?.id ?? USER_ID, aal: 'aal1' })));
  return stub;
}

/**
 * Service-role admin client over the same org_connections table. The route
 * uses it for the claim and the activation; putConnectionSecret is mocked
 * separately so the admin stub never needs the secret RPCs. Records each
 * write with the filters it was sent with.
 */
function adminClient(updateError: { message: string } | null = null) {
  table = connectionRows([startedRow()], updateError ? { updateError: updateError.message } : {});
  return {
    client: table.admin,
    get updates() {
      return table.writes.map((w) => w.values);
    },
    get eqArgs() {
      return table.writes.flatMap((w) => w.filters.filter((f) => f[1] === 'eq').map((f) => [f[0], f[2]]));
    },
  };
}

function callbackUrl(params: Record<string, string>) {
  const url = new URL('https://app.example.com/api/integrations/quickbooks/callback');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new Request(url.toString());
}

function location(res: Response) {
  return new URL(res.headers.get('location') ?? '');
}

describe('GET /api/integrations/quickbooks/callback', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW);
    table = connectionRows([startedRow()]);
    // Default: a signed-in admin. Individual tests override as needed.
    vi.mocked(getServerSession).mockResolvedValue(buildSession());
    vi.mocked(createClient).mockResolvedValue(userClient().client as never);
    vi.mocked(createAdminClient).mockImplementation(() => table.admin as never);
    vi.mocked(putConnectionSecret).mockResolvedValue('secret-handle-1');
    vi.mocked(exchangeCode).mockResolvedValue({
      accessToken: 'ACCESS-TOKEN-SECRET',
      refreshToken: 'REFRESH-TOKEN-SECRET',
      expiresAt: '2026-01-01T00:00:00.000Z',
      realmId: REALM_ID,
    });
  });

  it('redirects to /signin (302) when there is no session', async () => {
    // No authenticated cookie user -> the route bounces to /signin.
    vi.mocked(createClient).mockResolvedValueOnce(userClient({}, null).client as never);

    const res = await GET(
      callbackUrl({ code: 'c', state: STATE, realmId: REALM_ID }),
    );

    expect(res.status).toBe(302);
    expect(location(res).pathname).toBe('/signin');
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  // ── Account disable (0308) ────────────────────────────────────────────────
  // This route resolves its own principal with createClient() + auth.getUser(),
  // so it is covered by NONE of the three enforcement chokepoints
  // (loadSessionAndContext / withApiContext / resolvePortalContext). Without an
  // explicit guard, a disabled user holding a live cookie could replay the
  // consent redirect against a pending row they created before being disabled
  // and activate the connection — writing Vault secrets and an audit row
  // attributed to themselves.
  it('refuses a DISABLED account before exchanging the code or writing any secret', async () => {
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({
        'user_profiles.select': {
          data: [{ disabled_at: '2026-07-31T00:00:00.000Z' }],
          error: null,
        },
      }).client as never,
    );

    const res = await GET(
      callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }),
    );

    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('forbidden');

    // Nothing may have happened: no token exchange, no Vault write, no
    // activation, and no audit row in the disabled user's name.
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(putConnectionSecret).not.toHaveBeenCalled();
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('refuses with internal_error (not forbidden) when the account status cannot be read', async () => {
    // An unreadable status must NOT be reported as a disable: the disabled
    // wording tells people to contact an administrator, and saying that during
    // a database problem sends them somewhere no one can help them.
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({
        'user_profiles.select': { data: null, error: { message: 'db down' } },
      }).client as never,
    );

    const res = await GET(
      callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }),
    );

    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('internal_error');
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(putConnectionSecret).not.toHaveBeenCalled();
  });

  // ── Authenticator code (docket S43a) ──────────────────────────────────────
  // This route builds its own principal, so withApiContext's refusal of a
  // session that still owes its authenticator code never sees it. It asks the
  // same question (cookieSessionOwesStepUp, the shared rule) right after
  // getUser: an enrolled member signed in with the password alone cannot finish
  // a connect, and nothing is read, exchanged or written for them.
  it('refuses an enrolled session that has not entered its code, before reading or exchanging anything', async () => {
    const stub = userClient({}, { id: USER_ID, factors: [{ status: 'verified' }] });
    Object.assign(
      stub.client.auth,
      verifiedSessionAuth(() => ({ sub: USER_ID, aal: 'aal1' })),
    );
    vi.mocked(createClient).mockResolvedValueOnce(stub.client as never);

    const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

    expect(res.status).toBe(302);
    expect(location(res).pathname).toBe(SETTINGS_PATH);
    expect(location(res).searchParams.get('error')).toBe('forbidden');
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(putConnectionSecret).not.toHaveBeenCalled();
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    // Not the account status, not the pending row: no table at all.
    expect(stub.fromCalls).toEqual([]);
  });

  it('refuses an enrolled session whose level cannot be read (fail closed)', async () => {
    const stub = userClient({}, { id: USER_ID, factors: [{ status: 'verified' }] });
    Object.assign(
      stub.client.auth,
      verifiedSessionAuth(() => ({ sub: USER_ID, aal: 'aal2', read: 'error' })),
    );
    vi.mocked(createClient).mockResolvedValueOnce(stub.client as never);

    const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

    expect(location(res).searchParams.get('error')).toBe('forbidden');
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(stub.fromCalls).toEqual([]);
  });

  it("refuses an enrolled session whose session now holds another account's aal2 (review round 1)", async () => {
    // The cookie's refresh token and expires_at are the sender's to write, so
    // the level read can load another account's refreshed session after
    // getUser() validated this one. Its aal2 is not this member's code.
    const stub = userClient({}, { id: USER_ID, factors: [{ status: 'verified' }] });
    Object.assign(
      stub.client.auth,
      verifiedSessionAuth(() => ({ sub: 'another-account', aal: 'aal2' })),
    );
    // What an unbound level read (getAuthenticatorAssuranceLevel) answers after
    // that refresh: the other account's aal2.
    stub.client.auth.mfa.getAuthenticatorAssuranceLevel = vi.fn(async () => ({
      data: { currentLevel: 'aal2', nextLevel: 'aal2' },
      error: null,
    }));
    vi.mocked(createClient).mockResolvedValueOnce(stub.client as never);

    const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

    expect(location(res).searchParams.get('error')).toBe('forbidden');
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(putConnectionSecret).not.toHaveBeenCalled();
    expect(stub.fromCalls).toEqual([]);
  });

  it('an enrolled session that entered its code (aal2) finishes the connect', async () => {
    const stub = userClient({}, { id: USER_ID, factors: [{ status: 'verified' }] });
    Object.assign(
      stub.client.auth,
      verifiedSessionAuth(() => ({ sub: USER_ID, aal: 'aal2' })),
    );
    vi.mocked(createClient).mockResolvedValueOnce(stub.client as never);

    const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

    expect(location(res).searchParams.get('connected')).toBe('quickbooks');
    expect(exchangeCode).toHaveBeenCalledWith('auth-code', REALM_ID);
    expect(putConnectionSecret).toHaveBeenCalledTimes(1);
  });

  // ── The organization's authenticator policy ───────────────────────────────
  // The same answer pages and the API give (cookieSessionMfaState): when the
  // organization's policy requires an authenticator of this member and the
  // session has not met it, the callback answers with its `forbidden` redirect
  // before the code is exchanged or anything is written.
  describe("the organization's authenticator policy", () => {
    type Policy = 'optional' | 'admins_required' | 'all_required';
    type Shape = 'no authenticator' | 'authenticator, aal2' | 'factor removed, token at aal2';

    function policyClient(
      policy: Policy | QueryResult,
      role: Role,
      shape: Shape,
      overrides: Record<string, QueryResult | ((call: MockCall) => QueryResult)> = {},
    ) {
      const enrolled = shape === 'authenticator, aal2';
      const stub = userClient(
        {
          'organizations.select.maybeSingle':
            typeof policy === 'string' ? { data: [{ mfa_policy: policy }], error: null } : policy,
          'organization_members.select': { data: [{ role }], error: null },
          ...overrides,
        },
        { id: USER_ID, factors: enrolled ? [{ status: 'verified' }] : [] },
      );
      Object.assign(
        stub.client.auth,
        verifiedSessionAuth(() => ({
          sub: USER_ID,
          aal: shape === 'no authenticator' ? 'aal1' : 'aal2',
        })),
      );
      vi.mocked(createClient).mockResolvedValueOnce(stub.client as never);
      return stub;
    }

    // A manager holds integrations:manage only when it is granted to them.
    const GRANTED = {
      'user_permission_overrides.select': {
        data: [{ permission: 'integrations:manage', granted: true }],
        error: null,
      },
    };

    function expectRefusedBeforeAnyExchangeOrWrite(res: Response, stub: SupabaseStub) {
      expect(res.status).toBe(302);
      expect(location(res).pathname).toBe(SETTINGS_PATH);
      expect(location(res).searchParams.get('error')).toBe('forbidden');
      expect(location(res).searchParams.has('connected')).toBe(false);
      expect(exchangeCode).not.toHaveBeenCalled();
      expect(putConnectionSecret).not.toHaveBeenCalled();
      expect(createAdminClient).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
      expect(stub.chainsAll.has('org_connections.update')).toBe(false);
    }

    it.each([
      ['admins_required', 'admin', {}],
      ['admins_required', 'owner', {}],
      ['all_required', 'admin', {}],
      ['all_required', 'owner', {}],
      ['all_required', 'manager', GRANTED],
    ] as Array<[Policy, Role, Record<string, QueryResult>]>)(
      '%s, %s with no authenticator: forbidden, before any exchange or write',
      async (policy, role, overrides) => {
        const stub = policyClient(policy, role, 'no authenticator', overrides);

        const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

        expectRefusedBeforeAnyExchangeOrWrite(res, stub);
      },
    );

    // The account has no verified factor any more, while the session's token
    // still says aal2: the policy is met only by an account that has one.
    it.each([
      ['admins_required', 'admin'],
      ['admins_required', 'owner'],
      ['all_required', 'admin'],
    ] as Array<[Policy, Role]>)(
      '%s, %s whose factor was removed while the token is still at aal2: forbidden, before any exchange or write',
      async (policy, role) => {
        const stub = policyClient(policy, role, 'factor removed, token at aal2');

        const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

        expectRefusedBeforeAnyExchangeOrWrite(res, stub);
      },
    );

    it.each([
      ['hidden from the member', { data: [], error: null }],
      ['unreadable', { data: null, error: { message: 'timeout', code: '57014' } }],
    ] as Array<[string, QueryResult]>)(
      'a policy %s is held to the strictest one: an admin with no authenticator is refused',
      async (_how, answer) => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const stub = policyClient(answer, 'admin', 'no authenticator');

        const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

        expectRefusedBeforeAnyExchangeOrWrite(res, stub);
      },
    );

    it.each([
      ['optional', 'admin', 'no authenticator', {}, false, true, false],
      ['optional', 'admin', 'authenticator, aal2', {}, true, true, true],
      ['admins_required', 'manager', 'no authenticator', GRANTED, false, true, false],
      ['admins_required', 'admin', 'authenticator, aal2', {}, true, true, true],
      ['admins_required', 'owner', 'authenticator, aal2', {}, true, true, true],
      ['all_required', 'admin', 'authenticator, aal2', {}, true, true, true],
    ] as Array<[Policy, Role, Shape, Record<string, QueryResult>, boolean, boolean, boolean]>)(
      '%s, %s, %s: connects, and the context handed to audit carries the real authenticator state',
      async (policy, role, shape, overrides, mfaRequired, mfaSatisfied, mfaEnrolled) => {
        const admin = adminClient();
        vi.mocked(createAdminClient).mockReturnValue(admin.client as never);
        policyClient(policy, role, shape, overrides);

        const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

        expect(location(res).searchParams.get('connected')).toBe('quickbooks');
        expect(exchangeCode).toHaveBeenCalledWith('auth-code', REALM_ID);
        expect(putConnectionSecret).toHaveBeenCalledTimes(1);
        expect(admin.updates[1]).toMatchObject({ status: 'active' });
        expect(audit).toHaveBeenCalledTimes(1);
        const [, auditCtx] = vi.mocked(audit).mock.calls[0]!;
        expect(auditCtx).toMatchObject({
          organizationId: ORG_ID,
          userId: USER_ID,
          role,
          mfaRequired,
          mfaSatisfied,
          mfaEnrolled,
        });
      },
    );
  });

  it('redirects with error=access_denied when the user declined consent', async () => {
    const res = await GET(
      callbackUrl({ error: 'access_denied', state: STATE }),
    );

    expect(res.status).toBe(302);
    const loc = location(res);
    expect(loc.pathname).toBe(SETTINGS_PATH);
    expect(loc.searchParams.get('error')).toBe('access_denied');
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it('redirects with error=invalid_request when code/state/realmId are missing', async () => {
    // Missing code.
    const res = await GET(callbackUrl({ state: STATE, realmId: REALM_ID }));
    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('invalid_request');
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it('CSRF guard: redirects with error=invalid_state when no pending row matches the state', async () => {
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({ 'org_connections.select': { data: [], error: null } }).client as never,
    );

    const res = await GET(
      callbackUrl({ code: 'c', state: 'forged-state', realmId: REALM_ID }),
    );

    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('invalid_state');
    // The CSRF check happens before the token exchange — no tokens are fetched
    // for an unrecognized state.
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(putConnectionSecret).not.toHaveBeenCalled();
  });

  it('a COMPED organization whose integrations row is OFF can FINISH the connect it was allowed to start', async () => {
    // beginConnect passes on the comp. With a rows-only check here the admin
    // consented at Intuit and bounced back to a card that still said "not
    // connected", with no message. Exports are a separate question: the drainer
    // still requires the explicit enabled row.
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({
        'organization_modules.select': { data: [{ module_id: 'integrations', enabled: false }], error: null },
        'organizations.select': { data: [{ all_modules_comp: true }], error: null },
      }).client as never,
    );

    const res = await GET(callbackUrl({ code: 'c', state: STATE, realmId: REALM_ID }));

    expect(location(res).searchParams.get('error')).not.toBe('module_disabled');
    expect(exchangeCode).toHaveBeenCalled();
  });

  it('redirects with error=module_disabled (and skips exchangeCode) when integrations is off', async () => {
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({ 'organization_modules.select': { data: [], error: null } }).client as never,
    );

    const res = await GET(
      callbackUrl({ code: 'c', state: STATE, realmId: REALM_ID }),
    );

    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('module_disabled');
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(putConnectionSecret).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the module row',
      { 'organization_modules.select': { data: null, error: { message: 'timeout', code: '57014' } } },
    ],
    [
      'the comp flag, beside a row that says off',
      {
        'organization_modules.select': {
          data: [{ module_id: 'integrations', enabled: false }],
          error: null,
        },
        'organizations.select': { data: null, error: { message: 'timeout', code: '57014' } },
      },
    ],
  ] as Array<[string, Record<string, QueryResult>]>)(
    'a module state that could not be read (%s): the transient error code, never module_disabled, and nothing is exchanged or stored',
    async (_name, overrides) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.mocked(createClient).mockResolvedValueOnce(userClient(overrides).client as never);

      const res = await GET(callbackUrl({ code: 'c', state: STATE, realmId: REALM_ID }));

      expect(res.status).toBe(302);
      expect(location(res).searchParams.get('error')).toBe('internal_error');
      expect(exchangeCode).not.toHaveBeenCalled();
      expect(putConnectionSecret).not.toHaveBeenCalled();
    },
  );

  it('redirects with error=forbidden (and skips exchangeCode) when the role lacks integrations:manage', async () => {
    // manager does NOT hold integrations:manage (admin-only permission).
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({
        'organization_members.select': { data: [{ role: 'manager' }], error: null },
      }).client as never,
    );

    const res = await GET(
      callbackUrl({ code: 'c', state: STATE, realmId: REALM_ID }),
    );

    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('forbidden');
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(putConnectionSecret).not.toHaveBeenCalled();
  });

  // ── Effective permissions (docket S19) ─────────────────────────────────────
  // The gate is the member's EFFECTIVE set, the rule beginConnect applies, not
  // the role's static defaults. org_connections' write rule asks only for the
  // admin role (0146), so an admin whose integrations:manage was revoked can
  // write a pending row with a state of their choosing through PostgREST; a
  // static check here then let them finish the connect, storing the tokens of
  // an account they control and activating the export.
  it.each([
    ['for them (a member override)', 'user_permission_overrides.select'],
    ['for every admin (a role override)', 'role_permission_overrides.select'],
  ])(
    'refuses an admin whose integrations:manage was revoked %s, before exchanging the code or writing any secret',
    async (_how, table) => {
      vi.mocked(createClient).mockResolvedValueOnce(
        userClient({
          [table]: { data: [{ permission: 'integrations:manage', granted: false }], error: null },
        }).client as never,
      );

      const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

      expect(res.status).toBe(302);
      expect(location(res).searchParams.get('error')).toBe('forbidden');
      expect(exchangeCode).not.toHaveBeenCalled();
      expect(putConnectionSecret).not.toHaveBeenCalled();
      expect(createAdminClient).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    },
  );

  it('refuses with internal_error (not forbidden) when the permission overrides cannot be read', async () => {
    // Nothing is authorized without them, but nothing was revoked either: the
    // transient code, as for an unreadable account status.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({
        'user_permission_overrides.select': {
          data: null,
          error: { message: 'db down', code: '57014' },
        },
      }).client as never,
    );

    const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('internal_error');
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(putConnectionSecret).not.toHaveBeenCalled();
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it('the owner still finishes the connect when the overrides cannot be read (the lockout escape hatch)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({
        'organization_members.select': { data: [{ role: 'owner' }], error: null },
        'user_permission_overrides.select': { data: null, error: { message: 'db down' } },
      }).client as never,
    );

    const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

    expect(location(res).searchParams.get('connected')).toBe('quickbooks');
    expect(putConnectionSecret).toHaveBeenCalledTimes(1);
  });

  it('redirects with error=forbidden when the user is not an accepted member', async () => {
    vi.mocked(createClient).mockResolvedValueOnce(
      userClient({
        'organization_members.select': { data: [], error: null },
      }).client as never,
    );

    const res = await GET(
      callbackUrl({ code: 'c', state: STATE, realmId: REALM_ID }),
    );

    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('forbidden');
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it('happy path: exchanges code, writes the token blob to Vault, activates the connection, audits, and redirects', async () => {
    const admin = adminClient();
    vi.mocked(createAdminClient).mockReturnValue(admin.client as never);

    const res = await GET(
      callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }),
    );

    // Code exchange happened with the callback's code + realmId.
    expect(exchangeCode).toHaveBeenCalledWith('auth-code', REALM_ID);

    // Token blob is written to Vault under connector:<connectionId> with the
    // exact tokens from the exchange.
    expect(putConnectionSecret).toHaveBeenCalledTimes(1);
    const [, secretName, secretBlob] = vi.mocked(putConnectionSecret).mock.calls[0]!;
    expect(secretName).toBe(`connector:${CONNECTION_ID}`);
    expect(secretBlob).toEqual({
      accessToken: 'ACCESS-TOKEN-SECRET',
      refreshToken: 'REFRESH-TOKEN-SECRET',
      expiresAt: '2026-01-01T00:00:00.000Z',
    });

    // Connection flipped to active, realmId stamped, secret_id stored, oauth_state cleared.
    // Two writes: the state is used up first, then the claimed row is turned on.
    expect(admin.updates).toHaveLength(2);
    expect(admin.updates[0]).toEqual({ oauth_state: null });
    expect(admin.updates[1]).toMatchObject({
      status: 'active',
      external_account_id: REALM_ID,
      secret_id: 'secret-handle-1',
    });
    expect(admin.eqArgs[0]).toEqual(['id', CONNECTION_ID]);

    // Audited as integration.connected for this connection/org.
    expect(audit).toHaveBeenCalledTimes(1);
    const [auditPayload, auditCtx] = vi.mocked(audit).mock.calls[0]!;
    expect(auditPayload).toMatchObject({
      event: 'integration.connected',
      entityType: 'org_connection',
      entityId: CONNECTION_ID,
      extra: { provider: 'quickbooks' },
    });
    expect(auditCtx).toMatchObject({ organizationId: ORG_ID, userId: USER_ID });

    // 302 back to settings with connected=quickbooks.
    expect(res.status).toBe(302);
    const loc = location(res);
    expect(loc.pathname).toBe(SETTINGS_PATH);
    expect(loc.searchParams.get('connected')).toBe('quickbooks');
    expect(loc.searchParams.has('error')).toBe(false);

    // SECRET INVARIANT: tokens must NEVER leak into the redirect URL.
    const redirect = res.headers.get('location') ?? '';
    expect(redirect).not.toContain('ACCESS-TOKEN-SECRET');
    expect(redirect).not.toContain('REFRESH-TOKEN-SECRET');
  });

  it('redirects with error=internal_error when activating the connection fails', async () => {
    const admin = adminClient({ message: 'update boom' });
    vi.mocked(createAdminClient).mockReturnValue(admin.client as never);

    const res = await GET(
      callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }),
    );

    expect(res.status).toBe(302);
    expect(location(res).searchParams.get('error')).toBe('internal_error');
    // The connection was never activated, so no audit event should fire.
    expect(audit).not.toHaveBeenCalled();
  });

  // ── The connect state: this person, this session, 30 minutes, once ─────────
  // The pending row holds only a digest of the state, made from the provider,
  // the person who started, their session and the state. The callback forms
  // the same digest for the signed-in caller; whatever does not match finds
  // no row, and nothing is exchanged, written or audited.
  describe('the connect state belongs to the person and session that started it', () => {
    const OTHER_MEMBER = 'user-other-key-holder';

    /** A callback made by `sub` in session `sessionId` with `state`. */
    async function callAs(
      sub: string,
      sessionId: string | undefined,
      state: string,
      overrides: Record<string, QueryResult | ((call: MockCall) => QueryResult)> = {},
    ) {
      const stub = userClient(overrides, { id: sub });
      Object.assign(
        stub.client.auth,
        stubSessionAuth(() => ({ sub, aal: 'aal1', ...(sessionId ? { sessionId } : {}) })),
      );
      vi.mocked(createClient).mockResolvedValueOnce(stub.client as never);
      const res = await GET(callbackUrl({ code: 'auth-code', state, realmId: REALM_ID }));
      return { res, stub };
    }

    function expectNothingDone() {
      expect(exchangeCode).not.toHaveBeenCalled();
      expect(createAdminClient).not.toHaveBeenCalled();
      expect(putConnectionSecret).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
      expect(table.writes).toEqual([]);
    }

    it('another key holder who opens the starter link is refused, and the row is left as it was', async () => {
      const { res } = await callAs(OTHER_MEMBER, SESSION_B, STATE);

      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expectNothingDone();
      expect(table.rows[0]!.status).toBe('pending');
      expect(table.rows[0]!.oauth_state).toBe(digestOf({ provider: 'quickbooks', userId: USER_ID }));
    });

    it('only a digest is ever matched: a plain state on the row finishes for no one', async () => {
      table = connectionRows([startedRow({ oauth_state: STATE })]);

      const { res } = await callAs(OTHER_MEMBER, SESSION_B, STATE);

      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expectNothingDone();
      expect(table.rows[0]!.status).toBe('pending');
    });

    it('another key holder in a session with the very same id is refused too (the session id is a label, not the proof)', async () => {
      const { res } = await callAs(OTHER_MEMBER, SESSION_A, STATE);

      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expectNothingDone();
    });

    it('the same person in another session is refused', async () => {
      const { res } = await callAs(USER_ID, SESSION_B, STATE);

      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expectNothingDone();
    });

    it('a state someone else made up, with the starter in the right session, is refused', async () => {
      const { res } = await callAs(USER_ID, SESSION_A, stateMadeAgo(MINUTE, 'cd'.repeat(32)));

      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expectNothingDone();
    });

    it('the starter in the same session finishes it: used up first, then exchanged, stored, turned on, audited', async () => {
      const order: string[] = [];
      vi.mocked(exchangeCode).mockImplementationOnce(async () => {
        order.push(`exchange after ${table.writes.length} write(s)`);
        return { accessToken: 'a', refreshToken: 'r', expiresAt: '2026-01-01T00:00:00.000Z', realmId: REALM_ID };
      });

      const { res } = await callAs(USER_ID, SESSION_A, STATE);

      expect(location(res).searchParams.get('connected')).toBe('quickbooks');
      expect(order).toEqual(['exchange after 1 write(s)']);
      expect(table.rows[0]).toMatchObject({
        status: 'active',
        oauth_state: null,
        external_account_id: REALM_ID,
        secret_id: 'secret-handle-1',
      });
      expect(audit).toHaveBeenCalledTimes(1);
    });

    it('a state 29 minutes old still works', async () => {
      const state = stateMadeAgo(29 * MINUTE);
      table = connectionRows([startedRow({ oauth_state: digestOf({ provider: 'quickbooks', userId: USER_ID, state }) })]);

      const { res } = await callAs(USER_ID, SESSION_A, state);

      expect(location(res).searchParams.get('connected')).toBe('quickbooks');
    });

    it('a state more than 30 minutes old gives expired_state before any org_connections read', async () => {
      const state = stateMadeAgo(31 * MINUTE);
      table = connectionRows([startedRow({ oauth_state: digestOf({ provider: 'quickbooks', userId: USER_ID, state }) })]);

      const { res, stub } = await callAs(USER_ID, SESSION_A, state);

      expect(location(res).searchParams.get('error')).toBe('expired_state');
      expect(stub.fromCalls).not.toContain('org_connections');
      expectNothingDone();
    });

    it('a state in the old format gives invalid_state even for the person who started it', async () => {
      const old = '4f0a9b1c-2d3e-4f50-8a6b-7c8d9e0f1a2b';
      table = connectionRows([startedRow({ oauth_state: old })]);

      const { res, stub } = await callAs(USER_ID, SESSION_A, old);

      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expect(stub.fromCalls).not.toContain('org_connections');
      expectNothingDone();
    });

    it('a session that cannot be verified, or has no session id, or is another account, gives invalid_state before any org_connections read', async () => {
      for (const make of [
        () => ({ sub: USER_ID, aal: 'aal1' as const, read: 'error' as const, sessionId: SESSION_A }),
        () => ({ sub: USER_ID, aal: 'aal1' as const }),
        () => ({ sub: OTHER_MEMBER, aal: 'aal1' as const, sessionId: SESSION_A }),
      ]) {
        vi.clearAllMocks();
        const stub = userClient();
        Object.assign(stub.client.auth, stubSessionAuth(make));
        vi.mocked(createClient).mockResolvedValueOnce(stub.client as never);

        const res = await GET(callbackUrl({ code: 'auth-code', state: STATE, realmId: REALM_ID }));

        expect(location(res).searchParams.get('error')).toBe('invalid_state');
        expect(stub.fromCalls).not.toContain('org_connections');
        expectNothingDone();
      }
    });

    it('a state is used once: a second callback with it exchanges and writes nothing', async () => {
      const first = await callAs(USER_ID, SESSION_A, STATE);
      expect(location(first.res).searchParams.get('connected')).toBe('quickbooks');
      expect(exchangeCode).toHaveBeenCalledTimes(1);

      const second = await callAs(USER_ID, SESSION_A, STATE);

      expect(location(second.res).searchParams.get('error')).toBe('invalid_state');
      expect(exchangeCode).toHaveBeenCalledTimes(1);
      expect(putConnectionSecret).toHaveBeenCalledTimes(1);
      expect(audit).toHaveBeenCalledTimes(1);
    });

    it('two callbacks racing on one state: the claim that changes no row exchanges and writes nothing', async () => {
      // The member read still sees the pending row (the other callback claimed
      // it a moment ago), so only the claim itself can refuse.
      const seen = [startedRow()];
      table = connectionRows([startedRow({ oauth_state: null })]);

      const { res } = await callAs(USER_ID, SESSION_A, STATE, {
        'org_connections.select': servedLikePostgrest(seen),
      });

      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expect(exchangeCode).not.toHaveBeenCalled();
      expect(putConnectionSecret).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
      expect(table.writes).toHaveLength(1);
      expect(table.writes[0]!.matched).toBe(0);
    });

    it('a failed exchange leaves the state used up: a retry with it is refused', async () => {
      vi.mocked(exchangeCode).mockRejectedValueOnce(new Error('provider said no'));

      const first = await callAs(USER_ID, SESSION_A, STATE);
      expect(location(first.res).searchParams.get('error')).toBe('connect_failed');
      expect(table.rows[0]).toMatchObject({ status: 'pending', oauth_state: null });
      expect(audit).not.toHaveBeenCalled();

      const retry = await callAs(USER_ID, SESSION_A, STATE);
      expect(location(retry.res).searchParams.get('error')).toBe('invalid_state');
      expect(exchangeCode).toHaveBeenCalledTimes(1);
    });

    it('an activation that changes no row gives connect_failed, reports a warning and writes no audit', async () => {
      vi.mocked(exchangeCode).mockImplementationOnce(async () => {
        // A Disconnect lands between the claim and the activation.
        table.rows[0]!.status = 'disconnected';
        return { accessToken: 'a', refreshToken: 'r', expiresAt: '2026-01-01T00:00:00.000Z', realmId: REALM_ID };
      });

      const { res } = await callAs(USER_ID, SESSION_A, STATE);

      expect(location(res).searchParams.get('error')).toBe('connect_failed');
      expect(table.rows[0]!.status).toBe('disconnected');
      expect(audit).not.toHaveBeenCalled();
      expect(vi.mocked(reportError).mock.calls.map((c) => c[1])).toContainEqual({
        tag: 'oauth.callback.activate_refused',
        level: 'warning',
        extra: { provider: 'quickbooks' },
      });
    });

    it('a claim that errors gives internal_error and exchanges nothing; an activation that errors gives internal_error', async () => {
      table = connectionRows([startedRow()], { updateError: 'boom' });
      const { res } = await callAs(USER_ID, SESSION_A, STATE);
      expect(location(res).searchParams.get('error')).toBe('internal_error');
      expect(exchangeCode).not.toHaveBeenCalled();
    });

    it('every error redirect names the provider; the success redirect does not carry an error', async () => {
      const refused = await callAs(OTHER_MEMBER, SESSION_B, STATE);
      expect(location(refused.res).searchParams.get('provider')).toBe('quickbooks');

      vi.mocked(createClient).mockResolvedValueOnce(userClient().client as never);
      const declined = await GET(callbackUrl({ error: 'access_denied', state: STATE }));
      expect(location(declined).searchParams.get('error')).toBe('access_denied');
      expect(location(declined).searchParams.get('provider')).toBe('quickbooks');

      vi.mocked(createClient).mockResolvedValueOnce(userClient().client as never);
      const incomplete = await GET(callbackUrl({ code: 'c', state: STATE }));
      expect(location(incomplete).searchParams.get('error')).toBe('invalid_request');
      expect(location(incomplete).searchParams.get('provider')).toBe('quickbooks');
    });

    it('nothing secret is logged or reported: not the state, its digest, the code or the tokens', async () => {
      const spies = [
        vi.spyOn(console, 'log').mockImplementation(() => {}),
        vi.spyOn(console, 'warn').mockImplementation(() => {}),
        vi.spyOn(console, 'error').mockImplementation(() => {}),
      ];
      await callAs(OTHER_MEMBER, SESSION_B, STATE);
      await callAs(USER_ID, SESSION_A, stateMadeAgo(31 * MINUTE));
      vi.mocked(exchangeCode).mockRejectedValueOnce(new Error('provider said no'));
      await callAs(USER_ID, SESSION_A, STATE);

      const seen = JSON.stringify([
        vi.mocked(reportError).mock.calls.map((c) => [String((c[0] as Error)?.message), c[1]]),
        ...spies.map((s) => s.mock.calls),
      ]);
      const digest = digestOf({ provider: 'quickbooks', userId: USER_ID });
      for (const secret of [STATE, STATE.split('.')[1]!, digest, 'auth-code', 'ACCESS-TOKEN-SECRET', USER_ID, OTHER_MEMBER]) {
        expect(seen).not.toContain(secret);
      }
      spies.forEach((s) => s.mockRestore());
    });
  });
});
