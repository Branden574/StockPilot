import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The verified email-change service. What these tests PROVE (each was
 * mutation-checked against the implementation):
 *   * the new-side link carries sha224(newEmail + otp) — the value GoTrue
 *     STORES — and never the hashed_token generateLink returns for that side;
 *   * the current address is still canonical after a request: nothing writes
 *     user_profiles, and the unverified address gets exactly one message;
 *   * the refusal order: authenticator set-up owed → same-address → rate
 *     limit → MFA step-up → password → duplicate, each stopping before the
 *     next spends anything;
 *   * reconcile is idempotent and complete() tells the OLD address once;
 *   * (docket S25) both links carry `r`, signed for the account whose change
 *     it is, and a link that cannot be signed stops the request before
 *     anything is sent.
 */

const generateLink = vi.fn();
const getUserById = vi.fn();
const rpc = vi.fn();
const checkRateLimit = vi.fn();
const verifyPasswordSideChannel = vi.fn();
const sendEmail = vi.fn();

// A tiny table store so from().select()/update()/insert() behave.
const tables: Record<string, Record<string, unknown> | null> = {};
const auditRows: { metadata: Record<string, unknown>; created_at: string }[] = [];
const updates: { table: string; payload: Record<string, unknown> }[] = [];
const inserts: { table: string; payload: Record<string, unknown> }[] = [];

// The app's own record of the change it started (0511, docket S121); its
// behaviour is proved in email-change.own-record.test.ts. Here a request or a
// resend writes it, and the change pending in the auth server is the app's.
// It stores a SHA-256 digest of the address and the time it was written.
const ownRecord: { new_email_hash: string | null; requested_at: string | null } = {
  new_email_hash: null,
  requested_at: null,
};
const addressDigest = (a: string) => createHash('sha256').update(a.trim().toLowerCase()).digest('hex');

function fromStub(table: string) {
  if (table === 'email_change_requests') {
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: ownRecord.new_email_hash
              ? { new_email_hash: ownRecord.new_email_hash, source: 'web', requested_at: ownRecord.requested_at }
              : null,
            error: null,
          }),
        }),
      }),
      upsert: async (payload: { new_email_hash: string; requested_at: string }) => {
        ownRecord.new_email_hash = payload.new_email_hash;
        ownRecord.requested_at = payload.requested_at;
        return { error: null };
      },
      delete: () => ({
        eq: async () => {
          ownRecord.new_email_hash = null;
          ownRecord.requested_at = null;
          return { error: null };
        },
      }),
    };
  }
  return {
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data: tables[table] ?? null, error: null }),
        eq: () => ({
          order: () => ({ limit: async () => ({ data: auditRows, error: null }) }),
        }),
      }),
    }),
    update: (payload: Record<string, unknown>) => ({
      eq: async () => {
        updates.push({ table, payload });
        if (table === 'user_profiles' && tables.user_profiles) {
          tables.user_profiles = { ...tables.user_profiles, ...payload };
        }
        return { error: null };
      },
    }),
    insert: async (payload: Record<string, unknown>) => {
      inserts.push({ table, payload });
      return { error: null };
    },
  };
}

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    auth: { admin: { generateLink, getUserById } },
    from: (table: string) => fromStub(table),
    rpc,
  }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimit(...args),
}));
vi.mock('@/lib/auth/verify-password', () => ({
  verifyPasswordSideChannel: (...args: unknown[]) => verifyPasswordSideChannel(...args),
}));
vi.mock('@/lib/email/resend', () => ({
  sendEmail: (args: unknown) => sendEmail(args),
}));
// The signing value is a dull one under a neutral name, restored from a copy
// (src/test/secret-shaped-fixtures.guard.test.ts).
const envState = vi.hoisted(() => {
  const SIGNING_INPUT = 'test-only-signing-input';
  return {
    NEXT_PUBLIC_APP_URL: 'https://app.example.com',
    SUPABASE_SERVICE_ROLE_KEY: SIGNING_INPUT,
  };
});
vi.mock('@/lib/env', () => ({ env: envState }));
const INITIAL_ENV = { ...envState };
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
import * as reporter from '@/lib/error-reporter';
// The organization an audit row is filed under is the membership rule's
// answer (docket S74); that rule is tested over real membership rows in
// email-change.audit-organization.test.ts. Here the person is a member of org-1.
vi.mock('@/server/services/auth-audit', () => ({
  resolveDefaultOrgAndRole: vi.fn(async () => ({ organizationId: 'org-1', role: 'staff' })),
}));

import {
  cancelEmailChange,
  completeEmailChange,
  getEmailChangeStatus,
  mintEmailChangeLinks,
  reconcileProfileEmail,
  requestEmailChange,
  resendEmailChange,
} from './email-change';

import { emailedConfirmLink } from '@/test/confirm-link-check';

const USER_ID = '44444444-4444-4444-8444-444444444444';
/** What generateLink returns for the current side: a sha224 in hex, 56 characters. */
const CURRENT_SIDE_HASH = 'cd'.repeat(28);
const OLD = 'old@example.com';
const NEW = 'new@example.com';
const OTP_NEW = '12345678';
const sha224 = (s: string) => createHash('sha224').update(s).digest('hex');

function authUser(overrides: Record<string, unknown> = {}) {
  return { data: { user: { id: USER_ID, email: OLD, ...overrides } }, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(envState, INITIAL_ENV);
  for (const k of Object.keys(tables)) delete tables[k];
  auditRows.length = 0;
  updates.length = 0;
  inserts.length = 0;
  // Every change these tests hold was started by the app.
  ownRecord.new_email_hash = addressDigest(NEW);
  ownRecord.requested_at = new Date().toISOString();

  tables.user_profiles = {
    email: OLD,
    default_organization_id: 'org-1',
    full_name: 'Dana Keeler',
    disabled_at: null,
    deleted_at: null,
  };
  // Before a mint the account holds no change; once both links are minted it
  // holds the change with the time the auth server recorded for the request.
  getUserById.mockImplementation(async () =>
    generateLink.mock.calls.length >= 2
      ? authUser({ new_email: NEW, email_change_sent_at: new Date().toISOString() })
      : authUser(),
  );
  checkRateLimit.mockResolvedValue({ allowed: true });
  verifyPasswordSideChannel.mockResolvedValue({ ok: true });
  sendEmail.mockResolvedValue({ ok: true, id: 'msg' });
  rpc.mockImplementation(async (name: string) => {
    if (name === 'auth_user_exists_by_email') return { data: false, error: null };
    if (name === 'cancel_pending_email_change') return { data: true, error: null };
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  });
  generateLink.mockImplementation(async (params: { type: string }) => {
    if (params.type === 'email_change_current') {
      return {
        data: { properties: { hashed_token: CURRENT_SIDE_HASH, email_otp: '00000000' } },
        error: null,
      };
    }
    // The GoTrue bug: the returned hash is computed with the CURRENT email.
    return {
      data: { properties: { hashed_token: sha224(`${OLD}${OTP_NEW}`), email_otp: OTP_NEW } },
      error: null,
    };
  });
});

const REQUEST = {
  userId: USER_ID,
  newEmail: NEW,
  currentPassword: 'test-only-current-password',
  mfa: { enrolled: false, aal2: false, setUpOwed: false },
  source: 'web' as const,
};

describe('mintEmailChangeLinks — the GoTrue new-side hash bug', () => {
  it('builds the new-side link from sha224(newEmail + otp), NOT the returned hashed_token', async () => {
    const links = await mintEmailChangeLinks(OLD, NEW, USER_ID);
    const expectedNew = sha224(`${NEW}${OTP_NEW}`);
    expect(links.newUrl).toMatch(
      new RegExp(
        `^https://app\\.example\\.com/auth/confirm\\?token_hash=${expectedNew}&type=email_change&r=v1\\.[^&]+$`,
      ),
    );
    // The returned value (sha224(OLD + otp)) must not appear anywhere.
    expect(links.newUrl).not.toContain(sha224(`${OLD}${OTP_NEW}`));
    expect(links.currentUrl).toMatch(
      new RegExp(
        `^https://app\\.example\\.com/auth/confirm\\?token_hash=${CURRENT_SIDE_HASH}&type=email_change&r=v1\\.[^&]+$`,
      ),
    );
    // No `next` on either: the route hard-codes its destination.
    expect(links.newUrl).not.toContain('next=');
    expect(links.currentUrl).not.toContain('next=');
  });

  it('both links name the account whose change it is (S25), each signed for its own token', async () => {
    const links = await mintEmailChangeLinks(OLD, NEW, USER_ID);
    const current = emailedConfirmLink(links.currentUrl);
    const next = emailedConfirmLink(links.newUrl);
    expect(current).toMatchObject({
      type: 'email_change',
      tokenHash: CURRENT_SIDE_HASH,
      recipient: USER_ID,
    });
    expect(next).toMatchObject({
      type: 'email_change',
      tokenHash: sha224(`${NEW}${OTP_NEW}`),
      recipient: USER_ID,
    });
    expect(current.r).not.toBe(next.r);
  });

  it('mints nothing it cannot sign: no service key, or an account id that is not a UUID', async () => {
    await expect(mintEmailChangeLinks(OLD, NEW, 'u-1')).rejects.toMatchObject({
      code: 'internal_error',
    });
    envState.SUPABASE_SERVICE_ROLE_KEY = '';
    await expect(mintEmailChangeLinks(OLD, NEW, USER_ID)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });

  it('mints both sides with the CURRENT email as `email` and the target as `newEmail`', async () => {
    await mintEmailChangeLinks(OLD, NEW, USER_ID);
    expect(generateLink).toHaveBeenCalledTimes(2);
    expect(generateLink).toHaveBeenNthCalledWith(1, { type: 'email_change_current', email: OLD, newEmail: NEW });
    expect(generateLink).toHaveBeenNthCalledWith(2, { type: 'email_change_new', email: OLD, newEmail: NEW });
  });
});

describe('mintEmailChangeLinks: the auth server recorded the request (its time is what tells one request\'s links from the next)', () => {
  const reportError = vi.mocked(reporter.reportError);

  it('reads the account back once after both links are minted, and returns the links when the change has a readable request time', async () => {
    getUserById.mockResolvedValue(
      authUser({ new_email: NEW, email_change_sent_at: '2026-11-14T09:00:00.123456Z' }),
    );
    const links = await mintEmailChangeLinks(OLD, NEW, USER_ID);
    expect(links.currentUrl).toContain(CURRENT_SIDE_HASH);
    expect(getUserById).toHaveBeenCalledTimes(1);
    expect(getUserById).toHaveBeenCalledWith(USER_ID);
    // After the mint, not before it.
    expect(getUserById.mock.invocationCallOrder[0]).toBeGreaterThan(
      generateLink.mock.invocationCallOrder[1]!,
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    ['none at all', {}],
    ['null', { email_change_sent_at: null }],
    ['empty', { email_change_sent_at: '' }],
    ['not a time', { email_change_sent_at: 'not a time' }],
    ['a number', { email_change_sent_at: 1794636584 }],
  ])('a change recorded with a request time that is %s: no links, and one report that names no account', async (_label, fields) => {
    getUserById.mockResolvedValue(authUser({ new_email: NEW, ...fields }));
    await expect(mintEmailChangeLinks(OLD, NEW, USER_ID)).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [error, context] = reportError.mock.calls[0]!;
    expect(context).toMatchObject({ tag: 'email_change.request_time_missing' });
    const reported = `${(error as Error).message} ${JSON.stringify(context)}`;
    for (const secret of [USER_ID, OLD, NEW, CURRENT_SIDE_HASH, OTP_NEW]) {
      expect(reported).not.toContain(secret);
    }
  });

  it('the public words of that refusal say nothing about the auth server, an address or the account', async () => {
    getUserById.mockResolvedValue(authUser({ new_email: NEW }));
    // An internal error's public words are the generic ones (ServiceError).
    await expect(mintEmailChangeLinks(OLD, NEW, USER_ID)).rejects.toMatchObject({
      message: 'An internal error occurred. Please try again.',
    });
  });

  it('a request refused that way sends nothing and writes no "sent" audit row', async () => {
    getUserById.mockResolvedValue(authUser({ new_email: NEW }));
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({ code: 'internal_error' });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(inserts.filter((i) => i.table === 'audit_logs')).toEqual([]);
  });

  it('a resend refused that way sends nothing either', async () => {
    // A pending change with no request time is no longer the app's to re-send
    // (S121 N2 round 1: only a password change empties it), so Resend refuses
    // it before anything is minted, rather than failing at the time check.
    getUserById.mockResolvedValue(authUser({ new_email: NEW }));
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: { enrolled: false, aal2: false, setUpOwed: false }, source: 'web' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a read-back that fails does not stop the request: the links are returned, with a warning that it could not be checked', async () => {
    for (const answer of [
      { data: { user: null }, error: { status: 500, message: 'boom' } },
      { data: { user: null }, error: null },
    ]) {
      reportError.mockClear();
      getUserById.mockResolvedValue(answer);
      const links = await mintEmailChangeLinks(OLD, NEW, USER_ID);
      expect(links.newUrl).toContain('type=email_change');
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(reportError.mock.calls[0]![1]).toMatchObject({
        tag: 'email_change.request_time_unchecked',
        level: 'warning',
      });
      expect(JSON.stringify(reportError.mock.calls[0])).not.toContain(USER_ID);
    }
    reportError.mockClear();
    getUserById.mockRejectedValue(new Error('network'));
    await expect(mintEmailChangeLinks(OLD, NEW, USER_ID)).resolves.toMatchObject({
      sentAt: expect.any(String),
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});

describe('requestEmailChange — the happy path leaves the current address canonical', () => {
  it('sends one link to each address, writes nothing to the profile, and audits the request', async () => {
    const res = await requestEmailChange(REQUEST);
    expect(res.pendingEmail).toBe(NEW);
    expect(new Date(res.expiresAt).getTime() - new Date(res.sentAt).getTime()).toBe(60 * 60 * 1000);

    expect(sendEmail).toHaveBeenCalledTimes(2);
    const byTo = Object.fromEntries(
      sendEmail.mock.calls.map((c) => [c[0].to, c[0] as { subject: string; html: string; text: string }]),
    );
    expect(byTo[NEW]!.subject).toBe('Confirm your new StockPilot email');
    expect(byTo[NEW]!.text).toContain(`token_hash=${sha224(`${NEW}${OTP_NEW}`)}`);
    expect(byTo[OLD]!.subject).toBe(`Approve changing your StockPilot email to ${NEW}`);
    expect(byTo[OLD]!.text).toContain(`token_hash=${CURRENT_SIDE_HASH}`);
    // The new address must never receive the current-side (approval) token.
    expect(byTo[NEW]!.html).not.toContain(CURRENT_SIDE_HASH);
    // S25: each email's link names this account.
    expect(emailedConfirmLink(byTo[NEW]!.text).recipient).toBe(USER_ID);
    expect(emailedConfirmLink(byTo[OLD]!.text).recipient).toBe(USER_ID);

    // THE canonical-until-verified guarantee: no profile write of any kind.
    expect(updates.filter((u) => u.table === 'user_profiles')).toHaveLength(0);
    expect(tables.user_profiles!.email).toBe(OLD);

    const audit = inserts.find((i) => i.table === 'audit_logs');
    expect(audit?.payload).toMatchObject({
      user_id: USER_ID,
      organization_id: 'org-1',
      event: 'user.email.change_requested',
      metadata: expect.objectContaining({ from: OLD, to: NEW, source: 'web' }),
    });
  });

  it('normalises the target (trim + lowercase) before anything is compared or minted', async () => {
    const res = await requestEmailChange({ ...REQUEST, newEmail: '  New@Example.COM ' });
    expect(res.pendingEmail).toBe(NEW);
    expect(generateLink).toHaveBeenNthCalledWith(1, expect.objectContaining({ newEmail: NEW }));
  });
});

describe('a member who must set up an authenticator first', () => {
  const OWES = { enrolled: false, aal2: false, setUpOwed: true };
  const SET_UP_ANSWER = {
    code: 'forbidden',
    message: 'Multi-factor authentication required. Enroll in MFA before performing this action.',
    details: { reason: 'mfa_required' },
  };

  it('request: the name and avatar answer, before the account is read, a limit is spent, the password is tried or anything is sent', async () => {
    await expect(requestEmailChange({ ...REQUEST, mfa: OWES })).rejects.toMatchObject(SET_UP_ANSWER);
    expect(getUserById).not.toHaveBeenCalled();
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(verifyPasswordSideChannel).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(inserts).toEqual([]);
  });

  it('resend: the same, with a change pending', async () => {
    getUserById.mockResolvedValue(authUser({ new_email: NEW, email_change_sent_at: new Date().toISOString() }));
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: OWES, source: 'mobile' }),
    ).rejects.toMatchObject(SET_UP_ANSWER);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(inserts).toEqual([]);
  });

  it('the answer is mfaGateError for an account with no authenticator, the one the profile actions give', async () => {
    const { mfaGateError } = await import('./context');
    const expected = mfaGateError({ mfaEnrolled: false });
    const got = await requestEmailChange({ ...REQUEST, mfa: OWES }).catch((e: unknown) => e);
    expect(got).toMatchObject({ code: expected.code, message: expected.message, details: expected.details });
  });

  it('cancel takes no posture and still removes the pending change', async () => {
    getUserById.mockResolvedValue(authUser({ new_email: NEW, email_change_sent_at: new Date().toISOString() }));
    await expect(cancelEmailChange({ userId: USER_ID, source: 'web' })).resolves.toEqual({ cancelled: true });
  });

  it('owing nothing changes nothing: the request goes on to the limits and the password', async () => {
    await expect(requestEmailChange(REQUEST)).resolves.toMatchObject({ pendingEmail: NEW });
    expect(checkRateLimit).toHaveBeenCalled();
    expect(verifyPasswordSideChannel).toHaveBeenCalled();
  });
});

describe('requestEmailChange — refusal order (each stops before the next spends anything)', () => {
  it('same address (any case) is a validation error that spends NO rate-limit budget', async () => {
    await expect(requestEmailChange({ ...REQUEST, newEmail: 'OLD@example.com' })).rejects.toMatchObject({
      code: 'validation_error',
    });
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(generateLink).not.toHaveBeenCalled();
  });

  it('rate limit (user OR target) refuses BEFORE the password is checked — no password oracle', async () => {
    checkRateLimit.mockImplementation(async (key: string) => ({ allowed: !key.startsWith('emailchange-target:') }));
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({
      code: 'forbidden',
      details: { reason: 'rate_limited' },
    });
    expect(verifyPasswordSideChannel).not.toHaveBeenCalled();
    expect(generateLink).not.toHaveBeenCalled();
    // Both keys are closed-mode and keyed as designed.
    expect(checkRateLimit).toHaveBeenCalledWith(`emailchange:${USER_ID}`, 3, 15 * 60_000, 'closed');
    expect(checkRateLimit).toHaveBeenCalledWith(`emailchange-target:${NEW}`, 3, 15 * 60_000, 'closed');
  });

  it('an enrolled user at AAL1 gets aal2_required before the password is even tried', async () => {
    await expect(
      requestEmailChange({ ...REQUEST, mfa: { enrolled: true, aal2: false, setUpOwed: false } }),
    ).rejects.toMatchObject({ code: 'forbidden', details: { reason: 'aal2_required' } });
    expect(verifyPasswordSideChannel).not.toHaveBeenCalled();
    expect(generateLink).not.toHaveBeenCalled();
  });

  it('an enrolled user at AAL2 proceeds', async () => {
    await expect(requestEmailChange({ ...REQUEST, mfa: { enrolled: true, aal2: true, setUpOwed: false } })).resolves.toMatchObject({
      pendingEmail: NEW,
    });
  });

  it('the password check is told where the request came from: the phone API says phone, the website says web', async () => {
    await requestEmailChange({ ...REQUEST, source: 'mobile' });
    await requestEmailChange(REQUEST);
    expect(verifyPasswordSideChannel.mock.calls.map((call) => call[3])).toEqual(['phone', 'web']);
    expect(verifyPasswordSideChannel.mock.calls[0]!.slice(0, 3)).toEqual([
      expect.any(String),
      REQUEST.currentPassword,
      USER_ID,
    ]);
  });

  it('a wrong password is refused and mints nothing', async () => {
    verifyPasswordSideChannel.mockResolvedValue({ ok: false, reason: 'invalid_password', message: 'Password is incorrect.' });
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({ code: 'forbidden' });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a target already registered is refused with a generic message, and nothing is minted or sent', async () => {
    rpc.mockImplementation(async (name: string) =>
      name === 'auth_user_exists_by_email' ? { data: true, error: null } : { data: null, error: null },
    );
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({
      code: 'conflict',
      message: 'This email address cannot be used.',
    });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  /**
   * SP-101. The refusal above answers a question ("does this address have an
   * account?") that a signed-in user is not otherwise entitled to ask, and
   * concealing the answer is not achievable here (see the service header).
   * The mitigation we CAN offer is that every probe leaves a trail: the
   * refusal writes the same audit event as a real request, tagged with the
   * outcome, so repeated `target_exists` rows from one user are visible to an
   * operator. Before this, the exists branch threw before writeAudit and the
   * probe was completely invisible.
   */
  it('audits the refused duplicate target so enumeration attempts are detectable', async () => {
    rpc.mockImplementation(async (name: string) =>
      name === 'auth_user_exists_by_email' ? { data: true, error: null } : { data: null, error: null },
    );
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({ code: 'conflict' });

    const audit = inserts.filter((i) => i.table === 'audit_logs');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload).toMatchObject({
      user_id: USER_ID,
      organization_id: 'org-1',
      event: 'user.email.change_requested',
      metadata: expect.objectContaining({
        from: OLD,
        to: NEW,
        source: 'web',
        outcome: 'target_exists',
      }),
    });
    // The refusal is still a refusal: nothing minted, nothing mailed.
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('tags the delivered request with outcome "sent" so the two audit rows are distinguishable', async () => {
    await requestEmailChange(REQUEST);
    expect(inserts.find((i) => i.table === 'audit_logs')?.payload).toMatchObject({
      event: 'user.email.change_requested',
      metadata: expect.objectContaining({ outcome: 'sent' }),
    });
  });

  it('a disabled or tombstoned account is refused before any budget is spent', async () => {
    tables.user_profiles = { ...tables.user_profiles!, disabled_at: '2026-08-01T00:00:00Z' };
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({ code: 'forbidden' });
    tables.user_profiles = { ...tables.user_profiles!, disabled_at: null, deleted_at: '2026-08-01T00:00:00Z' };
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({ code: 'forbidden' });
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(generateLink).not.toHaveBeenCalled();
  });

  it('a link that cannot be signed stops the request before anything is sent (S25)', async () => {
    envState.SUPABASE_SERVICE_ROLE_KEY = '';
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({ code: 'internal_error' });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(inserts.filter((i) => i.table === 'audit_logs')).toHaveLength(0);
  });

  it('a failed delivery to EITHER address is an error (both confirmations are required)', async () => {
    sendEmail.mockImplementation(async (args: { to: string }) => ({ ok: args.to !== OLD }));
    await expect(requestEmailChange(REQUEST)).rejects.toMatchObject({ code: 'internal_error' });
  });
});

describe('getEmailChangeStatus / resend / cancel', () => {
  it('reports pending state straight from GoTrue, with a one-hour expiry', async () => {
    const sentAt = new Date(Date.now() - 5 * 60_000).toISOString();
    getUserById.mockResolvedValue(authUser({ new_email: NEW, email_change_sent_at: sentAt }));
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ email: OLD, pendingEmail: NEW, sentAt, expired: false });
    expect(new Date(s.expiresAt!).getTime() - new Date(sentAt).getTime()).toBe(60 * 60 * 1000);
  });

  it('marks a change whose links are older than an hour as expired', async () => {
    const sentAt = new Date(Date.now() - 61 * 60_000).toISOString();
    getUserById.mockResolvedValue(authUser({ new_email: NEW, email_change_sent_at: sentAt }));
    expect((await getEmailChangeStatus(USER_ID, 'web')).expired).toBe(true);
  });

  it.each([
    ['none', {}],
    ['null', { email_change_sent_at: null }],
    ['not a time', { email_change_sent_at: 'not a time' }],
  ])('a pending address with a request time that is %s is still reported, as waiting with its links expired', async (_label, fields) => {
    // What the auth server holds after a password change made while a change
    // is waiting: the pending address, and no request time. Shown so it can
    // be cancelled, and not the app's (S121 N2 round 1), so no Resend.
    getUserById.mockResolvedValue(authUser({ new_email: NEW, ...fields }));
    await expect(getEmailChangeStatus(USER_ID, 'web')).resolves.toEqual({
      email: OLD,
      pendingEmail: NEW,
      sentAt: null,
      expiresAt: null,
      expired: true,
      startedHere: false,
    });
  });

  it('nothing pending is never expired', async () => {
    await expect(getEmailChangeStatus(USER_ID, 'web')).resolves.toEqual({
      email: OLD,
      pendingEmail: null,
      sentAt: null,
      expiresAt: null,
      expired: false,
      startedHere: false,
    });
  });

  it('a pending address without a request time can be cancelled', async () => {
    getUserById.mockResolvedValue(authUser({ new_email: NEW }));
    await expect(cancelEmailChange({ userId: USER_ID, source: 'web' })).resolves.toEqual({
      cancelled: true,
    });
    expect(rpc).toHaveBeenCalledWith('cancel_pending_email_change', { p_user_id: USER_ID });
  });

  it('resend re-mints for the address GoTrue holds — never one supplied by the caller', async () => {
    getUserById.mockResolvedValue(authUser({ new_email: NEW, email_change_sent_at: new Date().toISOString() }));
    const r = await resendEmailChange({ userId: USER_ID, mfa: { enrolled: false, aal2: false, setUpOwed: false }, source: 'web' });
    expect(r.pendingEmail).toBe(NEW);
    // Both re-sent links name this account (S25).
    for (const call of sendEmail.mock.calls) {
      expect(emailedConfirmLink((call[0] as { text: string }).text).recipient).toBe(USER_ID);
    }
    expect(generateLink).toHaveBeenNthCalledWith(1, { type: 'email_change_current', email: OLD, newEmail: NEW });
    expect(checkRateLimit).toHaveBeenCalledWith(`emailchange-resend:${USER_ID}`, 3, 15 * 60_000, 'closed');
    expect(inserts.find((i) => i.table === 'audit_logs')?.payload).toMatchObject({ event: 'user.email.change_resent' });
  });

  it('resend with nothing pending is not_found and mints nothing', async () => {
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: { enrolled: false, aal2: false, setUpOwed: false }, source: 'web' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(generateLink).not.toHaveBeenCalled();
  });

  it('cancel calls the service-role RPC for this user and audits it', async () => {
    getUserById.mockResolvedValue(authUser({ new_email: NEW, email_change_sent_at: new Date().toISOString() }));
    const r = await cancelEmailChange({ userId: USER_ID, source: 'web' });
    expect(r.cancelled).toBe(true);
    expect(rpc).toHaveBeenCalledWith('cancel_pending_email_change', { p_user_id: USER_ID });
    expect(inserts.find((i) => i.table === 'audit_logs')?.payload).toMatchObject({
      event: 'user.email.change_cancelled',
      metadata: expect.objectContaining({ to: NEW }),
    });
  });
});

describe('reconcileProfileEmail — idempotent repair of the projection', () => {
  it('writes the auth email when the projection lags, and audits once', async () => {
    getUserById.mockResolvedValue(authUser({ email: NEW }));
    tables.user_profiles = { ...tables.user_profiles!, email: OLD };
    const r = await reconcileProfileEmail(USER_ID);
    expect(r).toMatchObject({ changed: true, email: NEW, previous: OLD });
    expect(updates).toEqual([{ table: 'user_profiles', payload: { email: NEW } }]);
    expect(inserts.filter((i) => i.payload.event === 'user.email.changed')).toHaveLength(1);
  });

  it('does nothing when the two already agree (case-insensitively)', async () => {
    getUserById.mockResolvedValue(authUser({ email: 'Old@Example.com' }));
    const r = await reconcileProfileEmail(USER_ID);
    expect(r.changed).toBe(false);
    expect(updates).toHaveLength(0);
    expect(inserts).toHaveLength(0);
  });

  it('running it five times produces one write and one audit row', async () => {
    getUserById.mockResolvedValue(authUser({ email: NEW }));
    for (let i = 0; i < 5; i++) await reconcileProfileEmail(USER_ID);
    expect(updates).toHaveLength(1);
    expect(inserts.filter((i) => i.payload.event === 'user.email.changed')).toHaveLength(1);
  });
});

describe('completeEmailChange — tells the OLD address, once', () => {
  it('sends the changed-notice to the previous address from the fresh audit row', async () => {
    getUserById.mockResolvedValue(authUser({ email: NEW }));
    tables.user_profiles = { ...tables.user_profiles!, email: NEW };
    auditRows.push({ metadata: { before: OLD, after: NEW }, created_at: new Date().toISOString() });
    const r = await completeEmailChange({ userId: USER_ID });
    expect(r).toEqual({ email: NEW, notifiedPreviousEmail: OLD });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const sent = sendEmail.mock.calls[0]![0] as { to: string; subject: string; text: string };
    expect(sent.to).toBe(OLD);
    expect(sent.subject).toBe('Your StockPilot email was changed');
    expect(sent.text).toContain(NEW);
  });

  it('does NOT re-alarm the old address for a stale change surfaced later', async () => {
    getUserById.mockResolvedValue(authUser({ email: NEW }));
    tables.user_profiles = { ...tables.user_profiles!, email: NEW };
    auditRows.push({ metadata: { before: OLD, after: NEW }, created_at: new Date(Date.now() - 60 * 60_000).toISOString() });
    const r = await completeEmailChange({ userId: USER_ID });
    expect(r.notifiedPreviousEmail).toBeNull();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
