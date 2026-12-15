import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: the set-up action writes the app's permission for the
 * factor (server/security/factor-confirm-permission.ts) after the sign-in
 * service has started the factor's challenge and immediately before it asks
 * the service to confirm the factor, and not before every earlier check has
 * passed: the signed-in session, the limiter, the password, an open set-up
 * that is not the passkey bridge, the same account before the code, and the
 * challenge. When the permission cannot be written the confirmation is not
 * asked for, and the person gets a plain sentence. After the service answers
 * (either way) what is left of the permission is removed. A confirmation the
 * service fails on its side, after a permission was written, is reported once
 * an hour per account; a wrong code is not.
 */

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), updateTag: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({
  requireSession: vi.fn(async () => ({
    userId: 'user-1',
    email: 'u@example.test',
    fullName: null,
    avatarUrl: null,
    defaultOrganizationId: 'org-1',
  })),
  requireOrgContext: vi.fn(),
}));
vi.mock('@/lib/auth/verify-password', () => ({
  verifyPasswordSideChannel: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 1000 })),
}));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/lib/auth/verified-claims', () => ({
  readVerifiedSessionClaims: vi.fn(async () => ({
    userId: 'user-1',
    sessionId: 'session-1',
    aal: 'aal1',
    amr: [],
  })),
}));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('@/server/services/auth-audit', () => ({ emitAuthAudit: vi.fn(async () => {}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/security/passkeys', () => ({
  passkeyStepFor: vi.fn(async () => 'none'),
  servingPasskeyIds: vi.fn(async () => []),
}));
vi.mock('@/server/security/factor-confirm-permission', () => ({
  allowFactorConfirm: vi.fn(async () => 'written'),
  dropFactorConfirm: vi.fn(async () => undefined),
  reportRefusedAfterPermission: vi.fn(async () => undefined),
}));

const h = vi.hoisted(() => ({
  factors: [] as Array<{ id: string; status: string; factor_type: string; friendly_name?: string }>,
  bridgeFactorId: null as string | null,
}));

const mfaStub = {
  challenge: vi.fn(async () => ({ data: { id: 'challenge-1' }, error: null as unknown })),
  verify: vi.fn(async () => ({ data: null, error: null as unknown })),
  listFactors: vi.fn(async () => ({ data: { all: h.factors, totp: [] }, error: null })),
};
const authStub = {
  mfa: mfaStub,
  getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
  signOut: vi.fn(async () => ({ error: null })),
};
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({ auth: authStub })),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.maybeSingle = async () => ({
      data: h.bridgeFactorId ? { factor_id: h.bridgeFactorId } : null,
      error: null,
    });
    return { from: () => q };
  }),
}));

import { readVerifiedSessionClaims } from '@/lib/auth/verified-claims';
import { verifyPasswordSideChannel } from '@/lib/auth/verify-password';
import { checkRateLimit } from '@/lib/rate-limit';
import { audit } from '@/server/services/audit';
import {
  allowFactorConfirm,
  dropFactorConfirm,
  reportRefusedAfterPermission,
} from '@/server/security/factor-confirm-permission';

import { verifyEnrollmentAction } from './mfa';

const NOT_WRITTEN =
  'Could not finish setting up your authenticator just now. Try again in a minute.';
const CODE = '246813';
/** A dull value under a neutral name (secret-shaped-fixtures guard). */
const ACCOUNT_VALUE = 'correct horse battery staple';
const OPEN = { id: 'f1', status: 'unverified', factor_type: 'totp', friendly_name: 'Phone' };
const WRONG_CODE = { name: 'AuthApiError', status: 422, code: 'mfa_verification_failed' };
const SERVER_FAULT = { name: 'AuthApiError', status: 500, code: 'unexpected_failure' };

const run = () => verifyEnrollmentAction({ factorId: 'f1', code: CODE, password: ACCOUNT_VALUE });
const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0]!;

beforeEach(() => {
  vi.clearAllMocks();
  h.factors = [OPEN];
  h.bridgeFactorId = null;
  mfaStub.challenge.mockResolvedValue({ data: { id: 'challenge-1' }, error: null });
  mfaStub.verify.mockResolvedValue({ data: null, error: null });
  vi.mocked(verifyPasswordSideChannel).mockResolvedValue({ ok: true } as Awaited<
    ReturnType<typeof verifyPasswordSideChannel>
  >);
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    count: 1,
    resetAt: Date.now() + 1000,
  });
  vi.mocked(readVerifiedSessionClaims).mockResolvedValue({
    userId: 'user-1',
    sessionId: 'session-1',
    aal: 'aal1',
    amr: [],
  } as Awaited<ReturnType<typeof readVerifiedSessionClaims>>);
  vi.mocked(allowFactorConfirm).mockResolvedValue('written');
});

describe('the permission is written after the challenge and before the confirmation', () => {
  it('writes it for this factor and this account, between the challenge and the verify', async () => {
    const res = await run();
    expect(res).toEqual({ ok: true, data: undefined });
    expect(allowFactorConfirm).toHaveBeenCalledTimes(1);
    expect(allowFactorConfirm).toHaveBeenCalledWith('user-1', 'f1');
    expect(order(mfaStub.challenge)).toBeLessThan(order(vi.mocked(allowFactorConfirm)));
    expect(order(vi.mocked(allowFactorConfirm))).toBeLessThan(order(mfaStub.verify));
  });

  it('comes after the password check, the limiter and the factor list', async () => {
    await run();
    const writeAt = order(vi.mocked(allowFactorConfirm));
    expect(order(vi.mocked(verifyPasswordSideChannel))).toBeLessThan(writeAt);
    expect(order(vi.mocked(checkRateLimit))).toBeLessThan(writeAt);
    expect(order(mfaStub.listFactors)).toBeLessThan(writeAt);
  });

  it('removes what is left after a successful answer', async () => {
    await run();
    expect(dropFactorConfirm).toHaveBeenCalledWith('f1');
    expect(order(mfaStub.verify)).toBeLessThan(order(vi.mocked(dropFactorConfirm)));
  });

  it('removes what is left after a wrong code, and after a service fault', async () => {
    mfaStub.verify.mockResolvedValueOnce({ data: null, error: WRONG_CODE });
    await run();
    expect(dropFactorConfirm).toHaveBeenCalledTimes(1);
    expect(dropFactorConfirm).toHaveBeenCalledWith('f1');
    vi.mocked(dropFactorConfirm).mockClear();
    mfaStub.verify.mockResolvedValueOnce({ data: null, error: SERVER_FAULT });
    await run();
    expect(dropFactorConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('nothing is written before every earlier check has passed', () => {
  const none = () => {
    expect(allowFactorConfirm).not.toHaveBeenCalled();
    expect(dropFactorConfirm).not.toHaveBeenCalled();
    expect(mfaStub.verify).not.toHaveBeenCalled();
  };

  it('a wrong password', async () => {
    vi.mocked(verifyPasswordSideChannel).mockResolvedValue({
      ok: false,
      reason: 'invalid_password',
      message: 'Incorrect password',
    } as Awaited<ReturnType<typeof verifyPasswordSideChannel>>);
    await run();
    none();
  });

  it('a spent limiter', async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: false,
      count: 6,
      resetAt: Date.now() + 1000,
    });
    await run();
    none();
  });

  it("a factor that is not an open set-up (verified, or not the account's)", async () => {
    h.factors = [{ ...OPEN, status: 'verified' }];
    await run();
    none();
    h.factors = [{ ...OPEN, id: 'other' }];
    await run();
    none();
  });

  it('the recorded passkey bridge', async () => {
    h.factors = [{ ...OPEN, friendly_name: 'sp-passkey-bridge-a1b2c3' }];
    h.bridgeFactorId = 'f1';
    await run();
    none();
  });

  it('a session that no longer holds the account (checked before the code)', async () => {
    vi.mocked(readVerifiedSessionClaims).mockResolvedValue({
      userId: 'user-2',
      sessionId: 'session-1',
      aal: 'aal1',
      amr: [],
    } as Awaited<ReturnType<typeof readVerifiedSessionClaims>>);
    await run();
    none();
  });

  it('a session that cannot be verified', async () => {
    vi.mocked(readVerifiedSessionClaims).mockResolvedValue(null);
    await run();
    none();
  });

  it('a challenge that could not be started', async () => {
    mfaStub.challenge.mockResolvedValue({ data: null as never, error: SERVER_FAULT });
    await run();
    none();
  });
});

describe('when the permission cannot be written', () => {
  it('answers a plain sentence and never asks for the confirmation', async () => {
    vi.mocked(allowFactorConfirm).mockResolvedValue('failed');
    const res = await run();
    expect(res).toEqual({ ok: false, error: { code: 'internal_error', message: NOT_WRITTEN } });
    expect(mfaStub.verify).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('goes on to the confirmation when the table is not there', async () => {
    vi.mocked(allowFactorConfirm).mockResolvedValue('not_installed');
    const res = await run();
    expect(res).toEqual({ ok: true, data: undefined });
    expect(mfaStub.verify).toHaveBeenCalledTimes(1);
  });
});

describe('a confirmation the service fails on its side', () => {
  it('is reported once the permission was written', async () => {
    mfaStub.verify.mockResolvedValueOnce({ data: null, error: SERVER_FAULT });
    const res = await run();
    expect(res.ok).toBe(false);
    expect(reportRefusedAfterPermission).toHaveBeenCalledWith('user-1', 'set_up');
  });

  it('is reported for a 5xx the SDK names a retryable fetch error, not for no answer at all', async () => {
    mfaStub.verify.mockResolvedValueOnce({
      data: null,
      error: { name: 'AuthRetryableFetchError', status: 500, message: 'failed' },
    });
    await run();
    expect(reportRefusedAfterPermission).toHaveBeenCalledTimes(1);
    vi.mocked(reportRefusedAfterPermission).mockClear();
    mfaStub.verify.mockResolvedValueOnce({
      data: null,
      error: { name: 'AuthRetryableFetchError', status: 0, message: 'failed' },
    });
    await run();
    expect(reportRefusedAfterPermission).not.toHaveBeenCalled();
  });

  it('is not reported for a wrong code', async () => {
    mfaStub.verify.mockResolvedValueOnce({ data: null, error: WRONG_CODE });
    await run();
    expect(reportRefusedAfterPermission).not.toHaveBeenCalled();
  });

  it('is not reported when no permission was written (table not there)', async () => {
    vi.mocked(allowFactorConfirm).mockResolvedValue('not_installed');
    mfaStub.verify.mockResolvedValueOnce({ data: null, error: SERVER_FAULT });
    await run();
    expect(reportRefusedAfterPermission).not.toHaveBeenCalled();
  });
});
