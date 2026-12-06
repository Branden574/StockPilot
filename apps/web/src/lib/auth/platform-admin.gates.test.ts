import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: the platform console's gates (requirePlatformAdmin for
 * pages, checkPlatformAdmin for actions) take the session's AAL2 and its
 * fresh step-up from an access token whose signature has been checked.
 *
 * They read the level through auth.mfa.getAuthenticatorAssuranceLevel() on a
 * fresh server client (the cookie's token decoded unchecked, plus its stored
 * user object, logged by auth-js as "could be insecure"), and the step-up's
 * `amr` timestamps from getSession()'s token, decoded unchecked.
 *
 * Two halves. The REAL server client and auth-js run against the fixture's
 * ES256 keys and Auth server (src/test/auth-session-fixture.ts) for the
 * sessions a platform admin really has. A stub then lets the Auth server
 * vouch for the admin while the cookie's own decode disagrees with the
 * verified claims: the gates must follow the verified claims, which the old
 * reads did not.
 */

const mode = vi.hoisted(() => ({ client: 'real' as 'real' | 'stub', stub: null as unknown }));

let jar = new Map<string, string>();
vi.mock('next/headers', async () => {
  const { cookieStoreOver } = await import('@/test/auth-session-fixture');
  return { cookies: async () => cookieStoreOver(jar), headers: async () => new Headers() };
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
// Stage 4 (plan 2.1 rule 21): the console gate also reads the passkey bridge
// record with the service role. These accounts hold none.
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
  }),
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));
vi.mock('./session', () => ({
  requireSession: vi.fn(async () => ({
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'member@example.com',
    fullName: null,
    avatarUrl: null,
    defaultOrganizationId: null,
  })),
}));
vi.mock('@/lib/supabase/server', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/supabase/server')>();
  return {
    createClient: async () => (mode.client === 'real' ? real.createClient() : mode.stub),
  };
});

import {
  FIXTURE_EMAIL,
  FIXTURE_USER_ID,
  INSECURE_USER_WARNING,
  fakeAuthServer,
  makeSigningKey,
  sessionClaims,
  sessionCookies,
  signAccessToken,
  withEditedPayload,
  type FakeAuthServer,
  type SigningKey,
} from '@/test/auth-session-fixture';

import {
  checkPlatformAdmin,
  currentUserIsPlatformAdmin,
  requirePlatformAdmin,
} from './platform-admin';

let projectKey: SigningKey;
let server: FakeAuthServer;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  projectKey = await makeSigningKey('project-kid-1');
});

beforeEach(() => {
  mode.client = 'real';
  mode.stub = null;
  server = fakeAuthServer(projectKey);
  vi.stubGlobal('fetch', server.fetch);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  jar = new Map();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function signIn(claims: Record<string, unknown>, token?: string) {
  jar = sessionCookies(token ?? (await signAccessToken(projectKey, claims)), claims);
}

const insecureWarnings = () =>
  warn.mock.calls.filter((c: unknown[]) => INSECURE_USER_WARNING.test(String(c[0]))).length;

describe('platform gates, real session reads', () => {
  it('a verified AAL2 session opens the console, with no warning and one Auth call (the verified email)', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60 }));
    await expect(requirePlatformAdmin()).resolves.toMatchObject({ userId: FIXTURE_USER_ID });
    expect(insecureWarnings()).toBe(0);
    expect(server.calls['/user']).toBe(1);
  });

  it('a verified AAL1 session gets the 404', async () => {
    await signIn(sessionClaims({ aal: 'aal1' }));
    await expect(requirePlatformAdmin()).rejects.toThrow('NOT_FOUND');
  });

  it('a token edited to claim AAL2 gets the 404', async () => {
    const real = await signAccessToken(projectKey, sessionClaims({ aal: 'aal1' }));
    const forged = sessionClaims({ aal: 'aal2', totpAgeSeconds: 10 });
    await signIn(forged, withEditedPayload(real, forged));
    await expect(requirePlatformAdmin()).rejects.toThrow('NOT_FOUND');
  });

  it('a dangerous action passes with a step-up asserted a minute ago', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60 }));
    await expect(checkPlatformAdmin({ requireStepUp: true })).resolves.toMatchObject({ ok: true });
    expect(insecureWarnings()).toBe(0);
  });

  it("an action's answer carries the email Auth verified, never the profile's (an audit row's actor)", async () => {
    const { FIXTURE_EMAIL } = await import('@/test/auth-session-fixture');
    const { requireSession } = await import('./session');
    // The profile column (member-writable) names someone else.
    const profile = {
      userId: '11111111-1111-4111-8111-111111111111',
      email: 'edited-profile@example.test',
      fullName: null,
      avatarUrl: null,
      defaultOrganizationId: null,
    };
    vi.mocked(requireSession).mockResolvedValueOnce(profile).mockResolvedValueOnce(profile);
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60 }));
    const withStepUp = await checkPlatformAdmin({ requireStepUp: true });
    expect(withStepUp).toMatchObject({ ok: true, verifiedEmail: FIXTURE_EMAIL });
    expect(withStepUp.ok && withStepUp.session.email).toBe('edited-profile@example.test');
    await expect(checkPlatformAdmin()).resolves.toMatchObject({
      ok: true,
      verifiedEmail: FIXTURE_EMAIL,
    });
  });

  it("an action's answer carries the id Auth verified, apart from the session's", async () => {
    const { requireSession } = await import('./session');
    // A session id that is not the fixture account's own.
    const profile = {
      userId: '22222222-2222-4222-8222-222222222222',
      email: 'edited-profile@example.test',
      fullName: null,
      avatarUrl: null,
      defaultOrganizationId: null,
    };
    vi.mocked(requireSession).mockResolvedValueOnce(profile).mockResolvedValueOnce(profile);
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60 }));
    const withStepUp = await checkPlatformAdmin({ requireStepUp: true });
    expect(withStepUp).toMatchObject({ ok: true, verifiedUserId: FIXTURE_USER_ID });
    expect(profile.userId).not.toBe(FIXTURE_USER_ID);
    expect(withStepUp.ok && withStepUp.session.userId).toBe(profile.userId);
    await expect(checkPlatformAdmin()).resolves.toMatchObject({
      ok: true,
      verifiedUserId: FIXTURE_USER_ID,
    });
  });

  it('a dangerous action carries when its step-up was asserted; a plain check does not', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60 }));
    const before = Date.now();
    const withStepUp = await checkPlatformAdmin({ requireStepUp: true });
    expect(withStepUp.ok).toBe(true);
    const at = withStepUp.ok ? Date.parse(withStepUp.stepUpAt ?? '') : NaN;
    expect(Number.isFinite(at)).toBe(true);
    // About a minute ago, by the verified claims' own clock (whole seconds).
    expect(before - at).toBeGreaterThanOrEqual(55_000);
    expect(before - at).toBeLessThanOrEqual(65_000);
    const plain = await checkPlatformAdmin();
    expect(plain.ok && 'stepUpAt' in plain).toBe(false);
  });

  it('a dangerous action is refused when the step-up is 20 minutes old', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 20 * 60 }));
    await expect(checkPlatformAdmin({ requireStepUp: true })).resolves.toEqual({
      ok: false,
      reason: 'aal2_required',
    });
  });

  it('an expired AAL2 token that cannot be refreshed is refused', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60, expiresIn: -120 }));
    const check = await checkPlatformAdmin({ requireStepUp: true });
    expect(check.ok).toBe(false);
  });
});

/**
 * Security invariant (docket S43c): an allowlisted account that has an
 * authenticator is a platform admin only on a session that has entered its
 * code. That holds for the gates that ask no fresh step-up too:
 * checkPlatformAdmin() with no option (sending a member a password reset), and
 * currentUserIsPlatformAdmin(), the gate of the two platform pages under
 * /dashboard/admin, of the support-ticket triage action and of "stop acting
 * as". An allowlisted account with no authenticator is unchanged: the console
 * itself and every dangerous action still ask for aal2 outright.
 *
 * The fixture's Auth server lists a verified TOTP factor for every account
 * unless it is named in `unenrolledUsers`.
 */
describe('an allowlisted account that owes its authenticator code is not served', () => {
  it('with an authenticator, at aal1: not a platform admin, and the action is refused with aal2_required', async () => {
    await signIn(sessionClaims({ aal: 'aal1' }));
    await expect(currentUserIsPlatformAdmin()).resolves.toBe(false);
    await expect(checkPlatformAdmin()).resolves.toEqual({ ok: false, reason: 'aal2_required' });
  });

  it('with an authenticator, at aal2 (however long ago the code was entered): served', async () => {
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 20 * 60 }));
    await expect(currentUserIsPlatformAdmin()).resolves.toBe(true);
    await expect(checkPlatformAdmin()).resolves.toMatchObject({ ok: true });
    expect(insecureWarnings()).toBe(0);
  });

  it('a token edited to claim aal2 is not aal2', async () => {
    const real = await signAccessToken(projectKey, sessionClaims({ aal: 'aal1' }));
    const forged = sessionClaims({ aal: 'aal2', totpAgeSeconds: 10 });
    await signIn(forged, withEditedPayload(real, forged));
    await expect(currentUserIsPlatformAdmin()).resolves.toBe(false);
    await expect(checkPlatformAdmin()).resolves.toMatchObject({ ok: false });
  });

  it('with no authenticator, at aal1: served as before, and no level is read', async () => {
    server.unenrolledUsers.add(FIXTURE_USER_ID);
    await signIn(sessionClaims({ aal: 'aal1' }));
    await expect(currentUserIsPlatformAdmin()).resolves.toBe(true);
    await expect(checkPlatformAdmin()).resolves.toMatchObject({ ok: true });
    // One Auth call per gate (the verified email, which lists the factors).
    expect(server.calls['/user']).toBe(2);
  });

  it('with no authenticator, the console and the dangerous actions still ask for aal2', async () => {
    server.unenrolledUsers.add(FIXTURE_USER_ID);
    await signIn(sessionClaims({ aal: 'aal1' }));
    await expect(requirePlatformAdmin()).rejects.toThrow('NOT_FOUND');
    await expect(checkPlatformAdmin({ requireStepUp: true })).resolves.toEqual({
      ok: false,
      reason: 'aal2_required',
    });
  });

  it('signed out, or not on the allowlist: not a platform admin', async () => {
    await expect(currentUserIsPlatformAdmin()).resolves.toBe(false);
    await expect(checkPlatformAdmin()).resolves.toEqual({ ok: false, reason: 'forbidden' });
    await signIn(sessionClaims({ aal: 'aal2', totpAgeSeconds: 60, email: 'someone@example.test' }));
    await expect(currentUserIsPlatformAdmin()).resolves.toBe(false);
    await expect(checkPlatformAdmin()).resolves.toEqual({ ok: false, reason: 'forbidden' });
  });
});

/**
 * GoTrue vouches for the admin (getUser), the verified claims are what
 * getClaims() returns, and the cookie's own decode (getSession,
 * getAuthenticatorAssuranceLevel) says AAL2 with a fresh TOTP.
 */
function vouchedAdmin(verified: Record<string, unknown> | null) {
  const now = Math.floor(Date.now() / 1000);
  const stored = {
    sub: FIXTURE_USER_ID,
    aal: 'aal2',
    amr: [{ method: 'totp', timestamp: now - 5 }],
  };
  const storedToken = `h.${Buffer.from(JSON.stringify(stored)).toString('base64url')}.s`;
  mode.client = 'stub';
  mode.stub = {
    auth: {
      getUser: async (jwt?: string) =>
        jwt
          ? { data: { user: null }, error: { name: 'AuthApiError', message: 'invalid JWT' } }
          : { data: { user: { id: FIXTURE_USER_ID, email: FIXTURE_EMAIL } }, error: null },
      getClaims: async () =>
        verified
          ? { data: { claims: verified }, error: null }
          : {
              data: null,
              error: { name: 'AuthInvalidJwtError', message: 'Invalid JWT signature' },
            },
      getSession: async () => ({ data: { session: { access_token: storedToken } }, error: null }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: {
            currentLevel: 'aal2',
            nextLevel: 'aal2',
            currentAuthenticationMethods: stored.amr,
          },
          error: null,
        }),
      },
    },
  };
}

describe('platform gates follow the VERIFIED claims, not the cookie', () => {
  it('verified AAL1, cookie AAL2: the console is a 404', async () => {
    vouchedAdmin({ sub: FIXTURE_USER_ID, aal: 'aal1', amr: [] });
    await expect(requirePlatformAdmin()).rejects.toThrow('NOT_FOUND');
  });

  it('claims that do not verify, cookie AAL2: the console is a 404', async () => {
    vouchedAdmin(null);
    await expect(requirePlatformAdmin()).rejects.toThrow('NOT_FOUND');
  });

  it('verified step-up 20 minutes old, cookie step-up 5 seconds old: refused', async () => {
    const now = Math.floor(Date.now() / 1000);
    vouchedAdmin({
      sub: FIXTURE_USER_ID,
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: now - 20 * 60 }],
    });
    await expect(checkPlatformAdmin({ requireStepUp: true })).resolves.toEqual({
      ok: false,
      reason: 'aal2_required',
    });
  });

  it('claims that do not verify, cookie step-up 5 seconds old: refused', async () => {
    vouchedAdmin(null);
    await expect(checkPlatformAdmin({ requireStepUp: true })).resolves.toEqual({
      ok: false,
      reason: 'aal2_required',
    });
  });
});
