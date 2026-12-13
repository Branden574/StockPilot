// Re-pinned by feat/private-realtime-channels-web: the sessions message goes through broadcastSessionsRevoked(userId, payload).
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The website's "forgot password" request counts on the allowance shared by
 * the typed address, unless the request carries a known-device cookie that
 * checks out for that address (lib/auth/known-device.ts): then it counts on
 * that browser's own allowance instead. The answer is the same ok() on every
 * path and the cookie is never written by this action.
 */

const { checkRateLimit, jar, SECRET, cookieSet, cookieDelete, sendPasswordResetEmail } = vi.hoisted(
  () => ({
    SECRET: 'a-long-random-test-secret-0123456789',
    checkRateLimit: vi.fn(),
    cookieSet: vi.fn(),
    cookieDelete: vi.fn(),
    sendPasswordResetEmail: vi.fn(),
    jar: { value: undefined as string | undefined },
  }),
);

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ 'x-forwarded-for': '203.0.113.7' })),
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'device-ref' && jar.value !== undefined ? { name, value: jar.value } : undefined,
    set: cookieSet,
    delete: cookieDelete,
  })),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/auth/login-device', () => ({ noteLoginDevice: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastSessionsRevoked: vi.fn() }));
vi.mock('@/lib/auth/password-reset-email', () => ({
  sendPasswordResetEmail: (...args: unknown[]) => sendPasswordResetEmail(...args),
}));
vi.mock('@/lib/auth/verify-password', () => ({ verifyPasswordSideChannel: vi.fn() }));
vi.mock('@/server/services/auth-audit', () => ({
  emitAuthAudit: vi.fn(async () => {}),
  resolveDefaultOrgAndRole: vi.fn(async () => ({ organizationId: null, role: null })),
}));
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
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import {
  addressDigest,
  issueKnownDeviceValue,
  readKnownDeviceValue,
} from '@/lib/auth/known-device';

import { requestPasswordResetAction } from './auth';

const EMAIL = 'member@example.com';

function cookieFor(email: string, secret = SECRET): string {
  const value = issueKnownDeviceValue(email, { secret });
  if (!value) throw new Error('no cookie');
  return value;
}

function keys(): string[] {
  return checkRateLimit.mock.calls.map((c) => c[0] as string);
}

describe('requestPasswordResetAction: known device allowance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jar.value = undefined;
    checkRateLimit.mockResolvedValue({ allowed: true });
    sendPasswordResetEmail.mockResolvedValue(true);
  });

  it('with a valid cookie for the address counts only on the known-device key', async () => {
    const value = cookieFor(EMAIL);
    jar.value = value;
    const device = readKnownDeviceValue(value, EMAIL, { secret: SECRET })!;

    const res = await requestPasswordResetAction({ email: 'Member@Example.com' });

    expect(res).toEqual({ ok: true, data: { ok: true } });
    expect(keys()).toEqual([
      `pwreset-req-known:${addressDigest(EMAIL)}:${device.deviceId}`,
      `pwreset-req-devices:${addressDigest(EMAIL)}`,
    ]);
    expect(checkRateLimit).toHaveBeenCalledWith(keys()[0], 3, 15 * 60_000, 'closed');
    expect(checkRateLimit).toHaveBeenCalledWith(keys()[1], 6, 15 * 60_000, 'closed');
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    // No raw address in the key.
    expect(keys().join(' ')).not.toContain('member@');
  });

  it('with no cookie counts on the shared key', async () => {
    await requestPasswordResetAction({ email: EMAIL });
    expect(keys()).toEqual([`pwreset-req:${EMAIL}`]);
  });

  it('with a forged cookie counts on the shared key', async () => {
    const real = cookieFor(EMAIL);
    const parts = real.split('.');
    jar.value = [parts[0], parts[1], parts[2], 'A'.repeat(43)].join('.');
    await requestPasswordResetAction({ email: EMAIL });
    expect(keys()).toEqual([`pwreset-req:${EMAIL}`]);

    checkRateLimit.mockClear();
    jar.value = cookieFor(EMAIL, 'another-long-test-secret-9876543210');
    await requestPasswordResetAction({ email: EMAIL });
    expect(keys()).toEqual([`pwreset-req:${EMAIL}`]);
  });

  it('with a cookie for a different address counts on the shared key', async () => {
    jar.value = cookieFor('someone.else@example.com');
    await requestPasswordResetAction({ email: EMAIL });
    expect(keys()).toEqual([`pwreset-req:${EMAIL}`]);
  });

  it('answers the same value on every path, allowed or refused, and never writes the cookie', async () => {
    const answers: unknown[] = [];
    for (const jarValue of [undefined, cookieFor(EMAIL), 'garbage', cookieFor('x@example.com')]) {
      for (const allowed of [true, false]) {
        jar.value = jarValue;
        checkRateLimit.mockResolvedValue({ allowed });
        answers.push(await requestPasswordResetAction({ email: EMAIL }));
      }
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toEqual({ ok: true, data: { ok: true } });
    expect(cookieSet).not.toHaveBeenCalled();
    expect(cookieDelete).not.toHaveBeenCalled();
  });

  it('a spent known-device allowance sends nothing and does not touch the shared key', async () => {
    jar.value = cookieFor(EMAIL);
    checkRateLimit.mockResolvedValue({ allowed: false });

    const res = await requestPasswordResetAction({ email: EMAIL });

    expect(res.ok).toBe(true);
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
    expect(keys().some((k) => k.startsWith('pwreset-req:'))).toBe(false);
  });

  it('a refusal by the ceiling across devices sends nothing, answers the same, and skips the shared key', async () => {
    jar.value = cookieFor(EMAIL);
    checkRateLimit.mockImplementation(async (key: string) => ({
      allowed: !key.startsWith('pwreset-req-devices:'),
    }));

    const res = await requestPasswordResetAction({ email: EMAIL });

    expect(res).toEqual({ ok: true, data: { ok: true } });
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
    expect(keys().some((k) => k.startsWith('pwreset-req:'))).toBe(false);
  });

  it('a device over its own limit does not spend the ceiling', async () => {
    jar.value = cookieFor(EMAIL);
    checkRateLimit.mockImplementation(async (key: string) => ({
      allowed: !key.startsWith('pwreset-req-known:'),
    }));
    await requestPasswordResetAction({ email: EMAIL });
    expect(keys().some((k) => k.startsWith('pwreset-req-devices:'))).toBe(false);
  });

  it('many different valid devices for one address: only 6 requests in the window send an email', async () => {
    // A counting limiter, so the keys behave as the real ones do.
    const counts = new Map<string, number>();
    checkRateLimit.mockImplementation(async (key: string, limit: number) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { allowed: n <= limit };
    });

    const answers: unknown[] = [];
    for (let i = 0; i < 9; i++) {
      jar.value = cookieFor(EMAIL); // a fresh device each time
      answers.push(await requestPasswordResetAction({ email: EMAIL }));
    }

    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(6);
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
  });

  it('one device still sends only 3 in the window', async () => {
    const counts = new Map<string, number>();
    checkRateLimit.mockImplementation(async (key: string, limit: number) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { allowed: n <= limit };
    });
    jar.value = cookieFor(EMAIL);
    for (let i = 0; i < 6; i++) await requestPasswordResetAction({ email: EMAIL });
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(3);
  });
});
