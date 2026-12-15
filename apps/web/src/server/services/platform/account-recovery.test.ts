// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Recover account access: a platform admin can clear an account's
 * authenticators when the person is locked out; audited, signed out
 * everywhere, emailed. Made-up people only. The gate, the limiter, the
 * service client, the sessions, the audit writers and the mail are faked at
 * their edges; the factor removal is the real one (server/security/
 * account-factors.ts) over the fake Auth admin client.
 */

const ADMIN = '0f100000-0000-4000-8000-0000000000ad';
const TARGET = '0f100000-0000-4000-8000-0000000000c3';
const OTHER_ADMIN_EMAIL = 'peer-admin@example.test';
const TARGET_EMAIL = 'riley@example.test';

type Factor = { id: string; factor_type: string; status?: string; friendly_name?: string | null };

const h = vi.hoisted(() => ({
  gate: vi.fn(),
  limit: vi.fn(),
  isAdmin: vi.fn((_e: string | null) => false),
  revoke: vi.fn(),
  sendMail: vi.fn(),
  platformAudit: vi.fn(),
  emitAudit: vi.fn(),
  reportError: vi.fn(async () => undefined),
  createAdmin: vi.fn(),
  log: [] as string[],
}));

vi.mock('@/lib/auth/platform-admin', () => ({
  checkPlatformAdmin: h.gate,
  isPlatformAdmin: h.isAdmin,
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.limit }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdmin }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/server/services/platform/sessions', () => ({ revokeAllSessionsForUser: h.revoke }));
vi.mock('@/server/services/platform/audit', () => ({ recordPlatformAudit: h.platformAudit }));
vi.mock('@/server/services/auth-audit', () => ({
  emitAuthAudit: h.emitAudit,
  resolveDefaultOrgAndRole: async () => ({ organizationId: 'org-1', role: 'member' }),
}));
vi.mock('@/server/security/platform-recovery-email', () => ({
  sendPlatformAccessRecoveredEmail: h.sendMail,
}));

import { recoverAccountAccess } from './account-recovery';

interface World {
  factors: Factor[];
  listError: boolean;
  deleteFails: Set<string>;
  passkeys: number;
  passkeyRpcError: boolean;
  codesError: boolean;
  codesDeleted: number;
  authEmail: string | null;
}
let w: World;

function fakeAdmin() {
  return {
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { id: TARGET, email: w.authEmail } }, error: null }),
        mfa: {
          listFactors: async () =>
            w.listError
              ? { data: null, error: { message: 'x' } }
              : { data: { factors: w.factors }, error: null },
          deleteFactor: async ({ id }: { id: string }) => {
            if (w.deleteFails.has(id)) return { error: { message: 'x' } };
            h.log.push(`delete_factor:${id}`);
            w.factors = w.factors.filter((f) => f.id !== id);
            return { error: null };
          },
        },
      },
    },
    from: (table: string) => {
      if (table === 'member_passkeys') {
        const q: Record<string, unknown> = {};
        q.select = () => q;
        q.eq = () => q;
        q.is = async () => ({ count: w.passkeys, error: null });
        return q;
      }
      if (table === 'mfa_recovery_codes') {
        const q: Record<string, unknown> = {};
        q.delete = () => q;
        q.eq = () => q;
        q.select = async () => {
          if (w.codesError) return { data: null, error: { code: 'XX000' } };
          h.log.push('codes_deleted');
          return { data: Array.from({ length: w.codesDeleted }, (_, i) => ({ id: String(i) })), error: null };
        };
        return q;
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn !== 'passkey_remove_all') throw new Error(`unexpected rpc ${fn}`);
      if (w.passkeyRpcError) return { data: null, error: { code: '22023' } };
      h.log.push(`passkey_remove_all:${String(args.p_reason)}`);
      const removed = w.passkeys;
      w.passkeys = 0;
      w.factors = w.factors.filter((f) => !(f.friendly_name ?? '').startsWith('sp-passkey-bridge-'));
      return { data: [{ removed, bridge_factor_id: null }], error: null };
    },
  };
}

const press = (over: Record<string, unknown> = {}) =>
  recoverAccountAccess({ targetUserId: TARGET, confirmEmail: TARGET_EMAIL, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  h.log = [];
  w = {
    factors: [{ id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: 'Phone' }],
    listError: false,
    deleteFails: new Set(),
    passkeys: 0,
    passkeyRpcError: false,
    codesError: false,
    codesDeleted: 10,
    authEmail: TARGET_EMAIL,
  };
  h.gate.mockResolvedValue({
    ok: true,
    session: { userId: ADMIN },
    verifiedEmail: 'console-admin@example.test',
    verifiedUserId: ADMIN,
  });
  h.limit.mockResolvedValue({ allowed: true, count: 1, resetAt: 0 });
  h.isAdmin.mockImplementation((e) => e === OTHER_ADMIN_EMAIL);
  h.revoke.mockImplementation(async () => {
    h.log.push('sessions_revoked');
    return { ok: true, sessionIds: ['s1'] };
  });
  h.sendMail.mockImplementation(async () => {
    h.log.push('mail');
    return true;
  });
  h.platformAudit.mockResolvedValue(true);
  h.emitAudit.mockResolvedValue(true);
  h.createAdmin.mockImplementation(() => fakeAdmin());
});

const nothingChanged = () => {
  expect(h.log).toEqual([]);
  expect(h.revoke).not.toHaveBeenCalled();
  expect(h.sendMail).not.toHaveBeenCalled();
  expect(h.platformAudit).not.toHaveBeenCalled();
  expect(h.emitAudit).not.toHaveBeenCalled();
};

describe('the checks, before anything is changed', () => {
  it('refuses a caller who is not a platform admin', async () => {
    h.gate.mockResolvedValue({ ok: false, reason: 'forbidden' });
    expect(await press()).toEqual({ ok: false, code: 'not_authorized' });
    expect(h.createAdmin).not.toHaveBeenCalled();
    nothingChanged();
  });

  it('refuses a session without a fresh second step, and says a code would do', async () => {
    h.gate.mockResolvedValue({ ok: false, reason: 'aal2_required' });
    expect(await press()).toEqual({ ok: false, code: 'not_authorized', stepUp: true });
    expect(h.gate).toHaveBeenCalledWith({ requireStepUp: true });
    expect(h.createAdmin).not.toHaveBeenCalled();
    nothingChanged();
  });

  it('refuses when the verified id is not the session id', async () => {
    h.gate.mockResolvedValue({
      ok: true,
      session: { userId: TARGET },
      verifiedEmail: 'console-admin@example.test',
      verifiedUserId: ADMIN,
    });
    expect(await press()).toEqual({ ok: false, code: 'not_authorized' });
    nothingChanged();
  });

  it("refuses the admin's own account, before the limiter or any read", async () => {
    expect(await press({ targetUserId: ADMIN })).toEqual({ ok: false, code: 'own_account' });
    expect(h.limit).not.toHaveBeenCalled();
    expect(h.createAdmin).not.toHaveBeenCalled();
    nothingChanged();
  });

  it('refuses a malformed id and a missing typed address', async () => {
    expect(await press({ targetUserId: 'nope' })).toEqual({ ok: false, code: 'invalid' });
    expect(await press({ confirmEmail: undefined })).toEqual({ ok: false, code: 'invalid' });
    nothingChanged();
  });

  it('refuses a wrong typed address and changes nothing', async () => {
    expect(await press({ confirmEmail: 'someone-else@example.test' })).toEqual({
      ok: false,
      code: 'email_mismatch',
    });
    nothingChanged();
  });

  it('accepts the typed address in another case, with spaces around it', async () => {
    const res = await press({ confirmEmail: `  ${TARGET_EMAIL.toUpperCase()} ` });
    expect(res.ok && res.changed).toBe(true);
  });

  it("refuses another platform admin's account", async () => {
    w.authEmail = OTHER_ADMIN_EMAIL;
    expect(await press({ confirmEmail: OTHER_ADMIN_EMAIL })).toEqual({
      ok: false,
      code: 'protected_admin',
    });
    nothingChanged();
  });

  it('refuses an account with no address', async () => {
    w.authEmail = null;
    expect(await press()).toEqual({ ok: false, code: 'no_email' });
    nothingChanged();
  });

  it('is limited per admin, in a closed bucket', async () => {
    h.limit.mockResolvedValue({ allowed: false, count: 6, resetAt: 0 });
    expect(await press()).toEqual({ ok: false, code: 'rate_limited' });
    expect(h.limit).toHaveBeenCalledWith(
      `platform-account-recovery:${ADMIN}`,
      5,
      15 * 60_000,
      'closed',
    );
    expect(h.createAdmin).not.toHaveBeenCalled();
    nothingChanged();
  });

  it('refuses when the authenticators cannot be read, changing nothing', async () => {
    w.listError = true;
    expect(await press()).toEqual({ ok: false, code: 'not_checked' });
    nothingChanged();
  });
});

describe('an account with no authenticator', () => {
  it('answers that nothing was needed and changes nothing', async () => {
    w.factors = [];
    expect(await press()).toEqual({ ok: true, changed: false });
    nothingChanged();
  });

  it('counts a factor never set up as no authenticator', async () => {
    w.factors = [{ id: 'f9', factor_type: 'totp', status: 'unverified', friendly_name: 'Phone' }];
    expect(await press()).toEqual({ ok: true, changed: false });
    nothingChanged();
  });
});

describe('the recovery', () => {
  it('removes the authenticators, deletes the codes, signs out, emails and records, in that order', async () => {
    const res = await press();
    expect(res).toMatchObject({
      ok: true,
      changed: true,
      email: TARGET_EMAIL,
      steps: {
        authenticatorsRemoved: 1,
        passkeysRemoved: null,
        authenticatorLeft: false,
        recoveryCodesCleared: 10,
        sessionsEnded: true,
        emailSent: true,
        recorded: true,
        accountLogged: true,
      },
    });
    expect(h.log).toEqual(['delete_factor:f1', 'codes_deleted', 'sessions_revoked', 'mail']);
    expect(h.sendMail).toHaveBeenCalledWith(TARGET_EMAIL, TARGET, { signedOutEverywhere: true });
  });

  it('writes one platform audit row and one account log row, with the count and no secret', async () => {
    await press();
    expect(h.platformAudit).toHaveBeenCalledTimes(1);
    const row = h.platformAudit.mock.calls[0]![0];
    expect(row).toMatchObject({
      actorUserId: ADMIN,
      actorEmail: 'console-admin@example.test',
      action: 'user_sign_in_method_removed',
      targetUserId: TARGET,
      detail: {
        scope: 'authenticators_cleared',
        authenticators_removed: 1,
        recovery_codes_cleared: 10,
        sessions_ended: true,
        email_sent: true,
      },
    });
    expect(h.emitAudit).toHaveBeenCalledTimes(1);
    expect(h.emitAudit.mock.calls[0]![0]).toMatchObject({
      event: 'mfa.recovery.platform_cleared',
      userId: TARGET,
      organizationId: 'org-1',
      extra: { actor_user_id: ADMIN, authenticators_removed: 1 },
    });
    const text = JSON.stringify([h.platformAudit.mock.calls, h.emitAudit.mock.calls]);
    expect(text).not.toContain('"f1"');
    expect(text).not.toContain(TARGET_EMAIL);
  });

  it('removes the passkey records (reason support) before the factors, and the passkey bridge factor with them', async () => {
    w.passkeys = 2;
    w.factors = [
      { id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: 'Phone' },
      { id: 'fb', factor_type: 'totp', status: 'verified', friendly_name: 'sp-passkey-bridge-ab12' },
    ];
    const res = await press();
    expect(res).toMatchObject({ ok: true, changed: true, steps: { passkeysRemoved: 2 } });
    expect(h.log.slice(0, 2)).toEqual(['passkey_remove_all:support', 'delete_factor:f1']);
    expect(w.factors).toEqual([]);
  });

  it('a mail failure keeps the recovery, is said, and is recorded', async () => {
    h.sendMail.mockImplementation(async () => false);
    const res = await press();
    expect(res).toMatchObject({ ok: true, changed: true, steps: { emailSent: false, sessionsEnded: true } });
    expect(h.log).toContain('delete_factor:f1');
    expect(h.platformAudit.mock.calls[0]![0].detail).toMatchObject({ email_sent: false });
  });

  it('a sign-out that fails is reported truthfully, and the email says so', async () => {
    h.revoke.mockResolvedValue({ ok: false, sessionIds: [] });
    const res = await press();
    expect(res).toMatchObject({
      ok: true,
      changed: true,
      steps: { authenticatorsRemoved: 1, sessionsEnded: false, emailSent: true },
    });
    expect(h.sendMail).toHaveBeenCalledWith(TARGET_EMAIL, TARGET, { signedOutEverywhere: false });
    expect(h.platformAudit.mock.calls[0]![0].detail).toMatchObject({ sessions_ended: false });
  });

  it('a sign-out that throws is the same', async () => {
    h.revoke.mockRejectedValue(new Error('down'));
    const res = await press();
    expect(res).toMatchObject({ ok: true, steps: { sessionsEnded: false } });
  });

  it('recovery codes that could not be deleted are said, and the rest still happens', async () => {
    w.codesError = true;
    const res = await press();
    expect(res).toMatchObject({
      ok: true,
      steps: { recoveryCodesCleared: null, sessionsEnded: true, emailSent: true },
    });
  });

  it('an audit row that is not written is said, and the recovery stands', async () => {
    h.platformAudit.mockResolvedValue(false);
    h.emitAudit.mockResolvedValue(false);
    const res = await press();
    expect(res).toMatchObject({ ok: true, steps: { recorded: false, accountLogged: false } });
  });

  it('an authenticator that could not be removed beside one that was is said', async () => {
    w.factors = [
      { id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: 'Phone' },
      { id: 'f2', factor_type: 'totp', status: 'verified', friendly_name: 'Laptop' },
    ];
    w.deleteFails.add('f2');
    const res = await press();
    expect(res).toMatchObject({
      ok: true,
      steps: { authenticatorsRemoved: 1, authenticatorLeft: true, sessionsEnded: true },
    });
  });

  it('passkeys removed but an authenticator left: no email, both records say why, sessions still ended', async () => {
    w.passkeys = 1;
    w.factors = [{ id: 'f2', factor_type: 'totp', status: 'verified', friendly_name: 'Laptop' }];
    w.deleteFails.add('f2');
    const res = await press();
    expect(res).toMatchObject({
      ok: true,
      changed: true,
      steps: {
        passkeysRemoved: 1,
        authenticatorsRemoved: 0,
        authenticatorLeft: true,
        emailSent: false,
        emailNotSentReason: 'authenticator_left',
        sessionsEnded: true,
      },
    });
    expect(h.sendMail).not.toHaveBeenCalled();
    expect(h.platformAudit.mock.calls[0]![0].detail).toMatchObject({
      email_sent: false,
      email_not_sent_reason: 'authenticator_left',
    });
    expect(h.emitAudit.mock.calls[0]![0].extra).toMatchObject({
      email_sent: false,
      email_not_sent_reason: 'authenticator_left',
    });
  });

  it('a mail that fails to send is recorded with its own reason', async () => {
    h.sendMail.mockImplementation(async () => false);
    await press();
    expect(h.platformAudit.mock.calls[0]![0].detail).toMatchObject({
      email_sent: false,
      email_not_sent_reason: 'send_failed',
    });
  });

  it('when no authenticator could be removed, nothing is signed out, deleted or sent', async () => {
    w.deleteFails.add('f1');
    expect(await press()).toEqual({ ok: false, code: 'authenticators_not_removed' });
    expect(h.log).toEqual([]);
    expect(h.revoke).not.toHaveBeenCalled();
    expect(h.sendMail).not.toHaveBeenCalled();
    expect(h.platformAudit).not.toHaveBeenCalled();
  });

  it('when the passkey records are refused, no factor is removed', async () => {
    w.passkeys = 1;
    w.passkeyRpcError = true;
    expect(await press()).toEqual({ ok: false, code: 'passkeys_not_removed' });
    expect(h.log).toEqual([]);
    nothingChanged();
  });
});
