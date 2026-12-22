// Re-pinned by feat/private-realtime-channels-web: the sessions message goes through broadcastSessionsRevoked(userId, payload).
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: a device that has signed in before has its own sign-in
 * attempt allowance, and every attempt without a verified cookie is still
 * counted on the allowance shared by the address.
 *
 *
 * signInAction counts an attempt on the allowance shared by the typed address
 * unless the request carries a cookie that checks out for that address
 * (lib/auth/known-device.ts); then it counts on that device's own allowance,
 * with a ceiling across the address's devices. The per-source allowance
 * applies either way. The cookie is set only after a correct password.
 */

const signInWithPassword = vi.fn();
const getAuthenticatorAssuranceLevel = vi.fn();
const cookieSet = vi.fn();

const { checkRateLimit, jar, SECRET } = vi.hoisted(() => ({
  SECRET: 'a-long-random-test-secret-0123456789',
  checkRateLimit: vi.fn(),
  jar: { value: undefined as string | undefined },
}));

vi.mock('next/headers', () => ({
  headers: vi.fn(
    async () => new Headers({ 'x-forwarded-for': '203.0.113.7', 'user-agent': 'vitest-agent' }),
  ),
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'device-ref' && jar.value !== undefined ? { name, value: jar.value } : undefined,
    set: cookieSet,
    delete: () => {},
  })),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/auth/login-device', () => ({ noteLoginDevice: vi.fn() }));
vi.mock('@/lib/auth/account-status', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/account-status')>()),
  noteDisabledAccountBlocked: vi.fn(),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastSessionsRevoked: vi.fn() }));
vi.mock('@/lib/auth/password-reset-email', () => ({ sendPasswordResetEmail: vi.fn() }));
vi.mock('@/lib/auth/verify-password', () => ({ verifyPasswordSideChannel: vi.fn() }));
vi.mock('@/server/services/auth-audit', () => ({
  emitAuthAudit: vi.fn(async () => {}),
  resolveDefaultOrgAndRole: vi.fn(async () => ({ organizationId: null, role: null })),
}));
vi.mock('@/server/security/account-events', () => ({ recordSignInBlocked: vi.fn() }));
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://sb.example.com',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
    NEXT_PUBLIC_APP_URL: 'https://app.example.com',
    CRON_SECRET: SECRET,
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimit(...args),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      signInWithPassword,
      getClaims: vi.fn(async () => ({ data: null, error: { message: 'no' } })),
      mfa: { getAuthenticatorAssuranceLevel },
    },
  }),
}));

import { ACCOUNT_DISABLED_MESSAGE } from '@stockpilot/core';

import { addressDigest, issueKnownDeviceValue, readKnownDeviceValue } from '@/lib/auth/known-device';
import { recordSignInBlocked } from '@/server/security/account-events';

import { signInAction } from './auth';

const INPUT = { email: 'User@Example.com', password: 'Passw0rd!', rememberMe: true };
const EMAIL = 'user@example.com';
const DIGEST = addressDigest(EMAIL);
const ALLOWED = { allowed: true, count: 1, resetAt: Date.now() + 60_000 };
const SPENT = { allowed: false, count: 99, resetAt: Date.now() + 60_000 };

function validCookie(email = EMAIL, now = new Date()): string {
  return issueKnownDeviceValue(email, { now, secret: SECRET })!;
}
function deviceIdOf(value: string): string {
  return readKnownDeviceValue(value, EMAIL, { secret: SECRET })!.deviceId;
}
const keysCalled = () => checkRateLimit.mock.calls.map((c) => c[0] as string);
const deviceCookieSets = () => cookieSet.mock.calls.filter((c) => c[0] === 'device-ref');

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('VERCEL', '1');
  jar.value = undefined;
  checkRateLimit.mockResolvedValue(ALLOWED);
  signInWithPassword.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
  getAuthenticatorAssuranceLevel.mockResolvedValue({
    data: { currentLevel: 'aal1', nextLevel: 'aal1' },
  });
});

describe('signInAction: a device that has signed in before', () => {
  it('with a valid cookie the attempt is counted on the device and the ceiling, not the shared allowance', async () => {
    const value = validCookie();
    jar.value = value;
    const res = await signInAction(INPUT);
    expect(res.ok).toBe(true);
    const id = deviceIdOf(value);
    expect(checkRateLimit).toHaveBeenNthCalledWith(1, `signin-device:${DIGEST}:${id}`, 5, 60_000, 'closed');
    expect(checkRateLimit).toHaveBeenNthCalledWith(2, `signin-devices:${DIGEST}`, 10, 60_000, 'closed');
    expect(checkRateLimit).toHaveBeenNthCalledWith(3, 'signin-ip:203.0.113.7', 30, 60_000, 'closed');
    expect(keysCalled()).not.toContain(`signin:${EMAIL}`);
  });

  it('the shared allowance is used up: the attempt proceeds on the device allowance', async () => {
    jar.value = validCookie();
    checkRateLimit.mockImplementation(async (key: string) => (key.startsWith('signin:') ? SPENT : ALLOWED));
    const res = await signInAction(INPUT);
    expect(res.ok).toBe(true);
    expect(signInWithPassword).toHaveBeenCalledTimes(1);
  });

  it("the device's own allowance is used up: refused, the password is not tried", async () => {
    jar.value = validCookie();
    checkRateLimit.mockImplementation(async (key: string) => (key.startsWith('signin-device:') ? SPENT : ALLOWED));
    const res = await signInAction(INPUT);
    expect(res).toEqual({
      ok: false,
      error: { code: 'rate_limited', message: 'Too many sign-in attempts. Try again in a minute.' },
    });
    expect(signInWithPassword).not.toHaveBeenCalled();
    expect(recordSignInBlocked).toHaveBeenCalledWith('sign_in_paused', EMAIL, expect.anything());
    expect(deviceCookieSets()).toHaveLength(0);
  });

  it('the ceiling across the address devices is used up: refused', async () => {
    jar.value = validCookie();
    checkRateLimit.mockImplementation(async (key: string) => (key.startsWith('signin-devices:') ? SPENT : ALLOWED));
    const res = await signInAction(INPUT);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('rate_limited');
    expect(signInWithPassword).not.toHaveBeenCalled();
    expect(deviceCookieSets()).toHaveLength(0);
  });

  it('the per-source allowance still applies with a valid cookie', async () => {
    jar.value = validCookie();
    checkRateLimit.mockImplementation(async (key: string) => (key.startsWith('signin-ip:') ? SPENT : ALLOWED));
    const res = await signInAction(INPUT);
    expect(res.ok).toBe(false);
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it('a limiter that could not count refuses and records nothing', async () => {
    jar.value = validCookie();
    checkRateLimit.mockResolvedValue({ ...SPENT, failed: true });
    const res = await signInAction(INPUT);
    expect(res.ok).toBe(false);
    expect(recordSignInBlocked).not.toHaveBeenCalled();
  });
});

describe('signInAction: every path without a verified cookie counts on the shared allowance', () => {
  const now = new Date();
  const [v, id, at, mac] = validCookie().split('.') as [string, string, string, string];
  const cases: Array<[string, () => string | undefined]> = [
    ['no cookie', () => undefined],
    ['an empty cookie', () => ''],
    ['an altered cookie', () => [v, id, at, mac.slice(0, -1) + (mac.endsWith('A') ? 'B' : 'A')].join('.')],
    ['a truncated cookie', () => validCookie().slice(0, 40)],
    ['a cookie issued for another address', () => validCookie('other@example.com')],
    ['an expired cookie', () => validCookie(EMAIL, new Date(now.getTime() - 91 * 86_400_000))],
    ['a cookie of another version', () => ['v2', id, at, mac].join('.')],
    ['a cookie of an older key', () => issueKnownDeviceValue(EMAIL, { secret: 'an-older-secret-value' })!],
  ];

  it.each(cases)('%s', async (_name, make) => {
    jar.value = make();
    await signInAction(INPUT);
    expect(checkRateLimit).toHaveBeenNthCalledWith(1, `signin:${EMAIL}`, 5, 60_000, 'closed');
    expect(keysCalled().some((k) => k.startsWith('signin-device'))).toBe(false);
  });

  it('with no secret configured, a cookie is not read', async () => {
    jar.value = validCookie();
    const { env } = await import('@/lib/env');
    const saved = (env as { CRON_SECRET?: string }).CRON_SECRET;
    (env as { CRON_SECRET?: string }).CRON_SECRET = '';
    try {
      await signInAction(INPUT);
      expect(checkRateLimit).toHaveBeenNthCalledWith(1, `signin:${EMAIL}`, 5, 60_000, 'closed');
      expect(deviceCookieSets()).toHaveLength(0);
    } finally {
      (env as { CRON_SECRET?: string }).CRON_SECRET = saved;
    }
  });

  it('a spent shared allowance refuses an attempt with a cookie that does not check out', async () => {
    jar.value = validCookie('other@example.com');
    checkRateLimit.mockImplementation(async (key: string) => (key.startsWith('signin:') ? SPENT : ALLOWED));
    const res = await signInAction(INPUT);
    expect(res.ok).toBe(false);
    expect(signInWithPassword).not.toHaveBeenCalled();
  });
});

describe('signInAction: when the cookie is set', () => {
  it('after a correct password: a new device gets a cookie that reads back for the address', async () => {
    await signInAction(INPUT);
    const sets = deviceCookieSets();
    expect(sets).toHaveLength(1);
    expect(readKnownDeviceValue(sets[0]![1], EMAIL, { secret: SECRET })).not.toBeNull();
    expect(sets[0]![2]).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
  });

  it('a device that came with a valid cookie keeps its id', async () => {
    const value = validCookie();
    jar.value = value;
    await signInAction(INPUT);
    const set = deviceCookieSets()[0]![1] as string;
    expect(readKnownDeviceValue(set, EMAIL, { secret: SECRET })?.deviceId).toBe(deviceIdOf(value));
  });

  it('also when a second sign-in step follows', async () => {
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: 'aal1', nextLevel: 'aal2' },
    });
    const res = await signInAction(INPUT);
    expect(res).toEqual({ ok: true, data: { next: '/signin/mfa' } });
    expect(deviceCookieSets()).toHaveLength(1);
  });

  it('not after a wrong password', async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { code: 'invalid_credentials', message: 'Invalid login credentials', status: 400 },
    });
    await signInAction(INPUT);
    expect(deviceCookieSets()).toHaveLength(0);
  });

  it('not after a disabled account', async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { code: 'user_banned', message: 'banned', status: 400 },
    });
    await signInAction(INPUT);
    expect(deviceCookieSets()).toHaveLength(0);
  });

  it('not after a refusal by a rate limit (shared, ip)', async () => {
    checkRateLimit.mockResolvedValue(SPENT);
    await signInAction(INPUT);
    expect(deviceCookieSets()).toHaveLength(0);
    checkRateLimit.mockImplementation(async (key: string) => (key.startsWith('signin-ip:') ? SPENT : ALLOWED));
    await signInAction(INPUT);
    expect(deviceCookieSets()).toHaveLength(0);
  });

  it("not after the sign-in service's own limit", async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { status: 429, code: 'over_request_rate_limit', message: 'too many' },
    });
    await signInAction(INPUT);
    expect(deviceCookieSets()).toHaveLength(0);
  });
});

describe('signInAction: the answer is the same with and without a cookie', () => {
  async function answer(cookie: string | undefined) {
    jar.value = cookie;
    return signInAction(INPUT);
  }

  it('a wrong password', async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { code: 'invalid_credentials', message: 'Invalid login credentials', status: 400 },
    });
    const without = await answer(undefined);
    const withCookie = await answer(validCookie());
    const forAnother = await answer(validCookie('other@example.com'));
    expect(withCookie).toEqual(without);
    expect(forAnother).toEqual(without);
    expect(without).toEqual({ ok: false, error: { code: 'unauthenticated', message: 'Invalid email or password' } });
  });

  it('a disabled account', async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { code: 'user_banned', message: 'banned', status: 400 },
    });
    const without = await answer(undefined);
    const withCookie = await answer(validCookie());
    expect(withCookie).toEqual(without);
    expect(without).toMatchObject({ ok: false, error: { code: 'account_disabled', message: ACCOUNT_DISABLED_MESSAGE } });
  });

  it('a refusal by a spent allowance', async () => {
    checkRateLimit.mockResolvedValue(SPENT);
    const without = await answer(undefined);
    const withCookie = await answer(validCookie());
    expect(withCookie).toEqual(without);
  });

  it('a sign-in that works', async () => {
    const without = await answer(undefined);
    const withCookie = await answer(validCookie());
    expect(withCookie).toEqual(without);
    expect(without).toEqual({ ok: true, data: { next: '/dashboard' } });
  });
});
