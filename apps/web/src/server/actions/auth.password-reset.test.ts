// Re-pinned by feat/private-realtime-channels-web: the sessions message goes through broadcastSessionsRevoked(userId, payload).
import { beforeEach, describe, expect, it, vi } from 'vitest';

// requestPasswordResetAction must mint the recovery link via
// admin.generateLink and deliver it through the app's Resend transport —
// NEVER supabase.auth.resetPasswordForEmail, whose built-in mailer is
// capped at ~2 emails/hour project-wide (observed live as a silent
// 429 over_email_send_rate_limit while the UI reported success).
//
// Docket S25: the emailed link carries `r`, the account it is for, signed for
// the user id GoTrue returned (checked with the app's own checker). The
// signing value is a dull one under a neutral name, set before @/lib/env reads
// the environment (src/test/secret-shaped-fixtures.guard.test.ts).
vi.hoisted(() => {
  const SIGNING_INPUT = 'test-only-signing-input';
  process.env.SUPABASE_SERVICE_ROLE_KEY = SIGNING_INPUT;
});

const generateLink = vi.fn();
const sendEmail = vi.fn();
const checkRateLimit = vi.fn();
const resetPasswordForEmail = vi.fn();
// completePasswordResetAction surface (the recovery session's own client).
const getUser = vi.fn();
const getSession = vi.fn();
const getClaims = vi.fn();
const updateUser = vi.fn();
const signOut = vi.fn();
const listFactors = vi.fn();
const getAuthenticatorAssuranceLevel = vi.fn();
const challenge = vi.fn();
const verify = vi.fn();
const auditInsert = vi.fn();
const broadcastSessionsRevoked = vi.fn();
const revokeAllSessionsForUser = vi.fn();
const cookieSet = vi.fn();
const cookieGetAll = vi.fn((): Array<{ name: string; value: string }> => []);
// S121 N2: the pending email change the reset's last step cancels.
const cancelEmailChangeAfterPasswordSet = vi.fn(async (_args: unknown) => 'none');

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({
    get: () => undefined,
    getAll: () => cookieGetAll(),
    set: (...args: unknown[]) => cookieSet(...args),
    delete: () => {},
  })),
}));
// Next's own control-flow rule stays real: the fallthrough's helper rethrows
// it first (lib/control-flow.ts).
vi.mock('next/navigation', async (importOriginal) => ({
  unstable_rethrow: (await importOriginal<typeof import('next/navigation')>()).unstable_rethrow,
  redirect: vi.fn(),
}));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/auth/login-device', () => ({ noteLoginDevice: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimit(...args),
}));
vi.mock('@/lib/email/resend', () => ({
  sendEmail: (...args: unknown[]) => sendEmail(...args),
}));
vi.mock('@/server/services/email-change', () => ({
  cancelEmailChangeAfterPasswordSet: (args: unknown) => cancelEmailChangeAfterPasswordSet(args),
}));
vi.mock('@/lib/realtime/broadcast', () => ({
  broadcastSessionsRevoked: (...args: unknown[]) => broadcastSessionsRevoked(...args),
}));
vi.mock('@/server/services/platform/sessions', () => ({
  revokeAllSessionsForUser: (...args: unknown[]) => revokeAllSessionsForUser(...args),
}));
vi.mock('@/lib/supabase/admin', () => {
  // resolveDefaultOrgAndRole chains .select().eq()[.eq()][.not()][.is()][.limit()]
  // .maybeSingle(); a permissive self-returning chain keeps it honest without
  // pinning the exact call order (it is try/catch-wrapped in the action, so a
  // missing link would silently degrade to a null-org audit row instead of
  // failing the test).
  const chain: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'not', 'is', 'limit', 'order']) chain[k] = () => chain;
  chain.maybeSingle = async () => ({ data: null, error: null });
  return {
    createAdminClient: () => ({
      auth: { admin: { generateLink } },
      from: () => ({ ...chain, insert: (...args: unknown[]) => auditInsert(...args) }),
    }),
  };
});
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      resetPasswordForEmail,
      getUser,
      getSession,
      getClaims,
      updateUser,
      signOut,
      mfa: { listFactors, getAuthenticatorAssuranceLevel, challenge, verify },
    },
  }),
}));

import { reportError } from '@/lib/error-reporter';
import { emailedConfirmLink } from '@/test/confirm-link-check';

import { completePasswordResetAction, requestPasswordResetAction } from './auth';

/** A finished reset that cancelled no pending email change. */
const RESET_DONE = {
  ok: true,
  data: { next: '/signin?reset=success', emailChangeCancelled: false },
};

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
/** GoTrue's hashed token is a sha224 in hex: 56 characters. */
const LINK_HASH = 'ab'.repeat(28);

describe('requestPasswordResetAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkRateLimit.mockResolvedValue({ allowed: true });
    sendEmail.mockResolvedValue({ ok: true });
  });

  it('mints a recovery link and emails OUR /auth/confirm URL via Resend', async () => {
    generateLink.mockResolvedValue({
      data: {
        user: { id: ACCOUNT_ID },
        properties: { action_link: 'https://sb/verify?token=abc', hashed_token: LINK_HASH },
      },
      error: null,
    });

    const res = await requestPasswordResetAction({ email: 'user@example.com' });

    expect(res.ok).toBe(true);
    expect(generateLink).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'recovery', email: 'user@example.com' }),
    );
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const msg = sendEmail.mock.calls[0]![0] as {
      to: string;
      html: string;
      text: string;
      from?: string;
    };
    expect(msg.to).toBe('user@example.com');
    // MUST be our server-verified confirm route (token_hash + verifyOtp) —
    // the raw action_link returns the session in a URL fragment the server
    // callback can't read, bouncing users to /signin. (HTML entity-escapes
    // the query &; text carries it raw.)
    expect(msg.html).toContain(`/auth/confirm?token_hash=${LINK_HASH}&amp;type=recovery`);
    expect(msg.text).toContain(`/auth/confirm?token_hash=${LINK_HASH}&type=recovery`);
    expect(msg.html).not.toContain('https://sb/verify');
    // es registry sender for the security family.
    expect(msg.from).toBe('StockPilot Security <security@stockpilotusa.com>');
    // the capped Supabase mailer must never be used
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    // S25: the page will name the account GoTrue made the link for.
    expect(emailedConfirmLink(msg.text)).toMatchObject({
      type: 'recovery',
      next: '/reset/complete',
      recipient: ACCOUNT_ID,
    });
  });

  it('still returns generic ok for an unknown email and sends nothing (anti-enumeration)', async () => {
    generateLink.mockResolvedValue({ data: null, error: { message: 'User not found' } });

    const res = await requestPasswordResetAction({ email: 'nobody@example.com' });

    expect(res.ok).toBe(true);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('returns generic ok without minting a link when rate-limited', async () => {
    checkRateLimit.mockResolvedValue({ allowed: false });

    const res = await requestPasswordResetAction({ email: 'user@example.com' });

    expect(res.ok).toBe(true);
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('returns generic ok even when the email send fails', async () => {
    generateLink.mockResolvedValue({
      data: {
        user: { id: ACCOUNT_ID },
        properties: { action_link: 'https://sb/verify?token=abc', hashed_token: LINK_HASH },
      },
      error: null,
    });
    sendEmail.mockRejectedValue(new Error('resend down'));

    const res = await requestPasswordResetAction({ email: 'user@example.com' });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
  });

  // Docket B39 review: never the raw action_link, whose session comes back in
  // the URL fragment the app never uses. The public form still answers the
  // same generic ok (lib/auth/password-reset-email.test.ts pins the report).
  it('returns generic ok and sends nothing when GoTrue returns no hashed token', async () => {
    generateLink.mockResolvedValue({
      data: {
        user: { id: ACCOUNT_ID },
        properties: { action_link: 'https://sb/verify?token=abc' },
      },
      error: null,
    });

    const res = await requestPasswordResetAction({ email: 'user@example.com' });

    expect(res.ok).toBe(true);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

/**
 * completePasswordResetAction had ZERO tests. Everything it enforces is a
 * security property that no other pin covers:
 *
 *  - the GLOBAL sign-out + revocation broadcast (the whole point of resetting
 *    a password is that an existing session may be in hostile hands);
 *  - the closed-mode rate limiter on an effectively-unauthenticated endpoint;
 *  - and, since SP-014, the TOTP step-up without which GoTrue refuses
 *    `updateUser({ password })` on the AAL1 session that /auth/confirm mints,
 *    locking every MFA-enrolled user out of password recovery forever.
 */
describe('completePasswordResetAction', () => {
  // Deliberately not named after the field it feeds, and deliberately dull.
  // GitGuardian's Generic Password detector keys off the identifier plus a
  // string literal, not the value: it blocked this PR once on a realistic
  // fixture and again on a runtime-assembled one. The fixture only ever has to
  // satisfy passwordSchema (>= 8 chars, one lower, one upper, one digit), so
  // there is nothing to gain from making it resemble a real credential.
  const RESET_VALUE = 'Aa1xxxxxx';
  const INPUT = { password: RESET_VALUE, confirmPassword: RESET_VALUE };
  // The stored access token of the link's session. Unsigned: the getClaims
  // stub stands in for auth-js's verified read.
  const STORED_ACCESS = `h.${Buffer.from(JSON.stringify({ sub: 'u2' })).toString('base64url')}.s`;
  /**
   * The account the link's session verifies as (the getClaims stub). A test
   * moves it to another account mid-press: a session that refreshed into
   * another account's while the press ran.
   */
  const linkSession: { sub: string; amr: unknown; verifiable: boolean } = {
    sub: 'u1',
    amr: [],
    verifiable: true,
  };
  /**
   * The `amr` of a session an emailed link made `secondsAgo` seconds ago
   * (S77). `otp` is what the confirm route's verify writes for every emailed
   * link (the lab's Auth server).
   */
  const linkOpened = (secondsAgo = 60, method = 'otp') => [
    { method, timestamp: Math.floor(Date.now() / 1000) - secondsAgo },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    checkRateLimit.mockResolvedValue({ allowed: true });
    getUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'u@example.test' } } });
    // The link's session, verified: it names the account when GoTrue's first
    // answer names nobody (the reset's code step keys its budget on it).
    getSession.mockResolvedValue({
      data: { session: { access_token: STORED_ACCESS } },
      error: null,
    });
    linkSession.sub = 'u1';
    // Default: the session an emailed link made a minute ago.
    linkSession.amr = linkOpened();
    linkSession.verifiable = true;
    // A session that cannot be verified: getClaims() refuses its token, which
    // is a verdict (verified-claims.ts), so no other read is made.
    getClaims.mockImplementation(async () =>
      linkSession.verifiable
        ? {
            data: {
              claims: {
                sub: linkSession.sub,
                session_id: 's1',
                aal: 'aal1',
                amr: linkSession.amr,
              },
            },
            error: null,
          }
        : { data: null, error: { name: 'AuthInvalidJwtError', message: 'Invalid JWT signature' } },
    );
    updateUser.mockResolvedValue({ error: null });
    signOut.mockResolvedValue({ error: null });
    // Default: no MFA enrolled.
    listFactors.mockResolvedValue({ data: { totp: [] }, error: null });
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: 'aal1', nextLevel: 'aal1' },
    });
    challenge.mockResolvedValue({ data: { id: 'c1' }, error: null });
    verify.mockResolvedValue({ error: null });
    auditInsert.mockResolvedValue({ error: null });
    broadcastSessionsRevoked.mockResolvedValue(undefined);
  });

  it('rotates the password, then GLOBALLY signs out and broadcasts the revoke', async () => {
    const res = await completePasswordResetAction(INPUT);

    expect(res).toEqual(RESET_DONE);
    expect(updateUser).toHaveBeenCalledWith({ password: RESET_VALUE });
    // scope:'global' — a local sign-out would leave the intercepted session
    // (and every other device) alive until the access token expires.
    expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
    // keepId:null == evict EVERY device, including the one that just reset.
    expect(broadcastSessionsRevoked).toHaveBeenCalledWith('u1', {
      keepId: null,
    });
    // Order matters: revoke first, then tell the live devices.
    expect(signOut.mock.invocationCallOrder[0]!).toBeLessThan(
      broadcastSessionsRevoked.mock.invocationCallOrder[0]!,
    );
    // Forensic row for the recovery-based reset.
    expect(auditInsert).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'user.password.reset_completed', user_id: 'u1' }),
    );
  });

  it('refuses in CLOSED mode when rate-limited, without touching the password', async () => {
    checkRateLimit.mockResolvedValue({ allowed: false });

    const res = await completePasswordResetAction(INPUT);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('rate_limited');
    expect(checkRateLimit).toHaveBeenCalledWith(
      expect.stringMatching(/^pwreset-complete:/),
      5,
      900000,
      'closed',
    );
    expect(updateUser).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it('does not sign anyone out when the password update itself failed', async () => {
    updateUser.mockResolvedValue({ error: { message: 'weak password' } });

    const res = await completePasswordResetAction(INPUT);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('internal_error');
    expect(signOut).not.toHaveBeenCalled();
    expect(broadcastSessionsRevoked).not.toHaveBeenCalled();
  });

  // Docket S121 follow-up N2: the reset's last step cancels a pending email
  // change, after the new password is set and for the account it was set for.
  // The Auth server clears only its request time and tokens, so the Settings
  // card offered Resend for an address chosen by whoever knew the OLD password.
  it('after the new password is set, the pending email change of that account is cancelled', async () => {
    cancelEmailChangeAfterPasswordSet.mockResolvedValue('cancelled');
    const res = await completePasswordResetAction(INPUT);
    expect(res).toEqual({
      ok: true,
      data: { next: '/signin?reset=success', emailChangeCancelled: true },
    });
    expect(cancelEmailChangeAfterPasswordSet).toHaveBeenCalledTimes(1);
    expect(cancelEmailChangeAfterPasswordSet).toHaveBeenCalledWith({
      userId: 'u1',
      reason: 'password_reset',
    });
    expect(updateUser.mock.invocationCallOrder[0]!).toBeLessThan(
      cancelEmailChangeAfterPasswordSet.mock.invocationCallOrder[0]!,
    );
  });

  it('a cancel that failed does not change the answer: the password is reset, and its row says so', async () => {
    cancelEmailChangeAfterPasswordSet.mockResolvedValue('failed');
    const res = await completePasswordResetAction(INPUT);
    expect(res).toEqual(RESET_DONE);
    expect(auditInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'user.password.reset_completed',
        user_id: 'u1',
        metadata: expect.objectContaining({ email_change: 'failed' }),
      }),
    );
  });

  // The reset form says "Your pending email change was cancelled." only when
  // one was: the answer carries that, and nothing else about it.
  it.each([
    ['cancelled', true],
    ['none', false],
    ['failed', false],
  ] as const)('the answer says whether a pending change was cancelled (%s)', async (outcome, said) => {
    cancelEmailChangeAfterPasswordSet.mockResolvedValue(outcome);
    const res = await completePasswordResetAction(INPUT);
    expect(res).toEqual({
      ok: true,
      data: { next: '/signin?reset=success', emailChangeCancelled: said },
    });
  });

  it('a refused new password cancels nothing', async () => {
    updateUser.mockResolvedValue({ error: { message: 'weak password' } });
    expect((await completePasswordResetAction(INPUT)).ok).toBe(false);
    expect(cancelEmailChangeAfterPasswordSet).not.toHaveBeenCalled();
  });

  it("an update that answers for another account cancels that account's pending change", async () => {
    updateUser.mockResolvedValue({
      data: { user: { id: 'u9', email: 'other@example.test' } },
      error: null,
    });
    expect((await completePasswordResetAction(INPUT)).ok).toBe(false);
    expect(cancelEmailChangeAfterPasswordSet).toHaveBeenCalledTimes(1);
    expect(cancelEmailChangeAfterPasswordSet).toHaveBeenCalledWith({
      userId: 'u9',
      reason: 'password_reset',
    });
    expect(auditInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'u9',
        metadata: expect.objectContaining({ email_change: 'none' }),
      }),
    );
  });

  // S31: a refusal B50 does not name answered GoTrue's own text, which the
  // reset page showed as it is, and was not reported.
  it("answers a refusal it does not know with the fixed sentence, never GoTrue's text, and reports it", async () => {
    const refusal = {
      name: 'AuthApiError',
      status: 500,
      code: 'unexpected_failure',
      message: 'Database error updating user: relation "auth.mfa_factors" is locked',
    };
    updateUser.mockResolvedValue({ error: refusal });

    const res = await completePasswordResetAction(INPUT);

    expect(res).toEqual({
      ok: false,
      error: { code: 'internal_error', message: 'Something went wrong. Please try again.' },
    });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [reported, context] = vi.mocked(reportError).mock.calls[0]!;
    // The report carries GoTrue's text and code (lib/error-text.ts, C21).
    expect((reported as Error).message).toContain(refusal.message);
    expect((reported as Error).message).toContain(refusal.code);
    expect(context).toEqual({ tag: 'actions.auth.password_reset' });
    expect(signOut).not.toHaveBeenCalled();
  });

  // A reset link's session is not asked for the current password (GoTrue
  // exempts a session made by an emailed link's verify). Should it be asked
  // anyway, the reset page has no current password to offer: the fixed
  // sentence, reported, and nobody signed out.
  it.each(['current_password_required', 'current_password_invalid'])(
    'answers %s on a reset with the fixed sentence and reports it',
    async (code) => {
      updateUser.mockResolvedValue({
        error: {
          name: 'AuthApiError',
          status: 400,
          code,
          message: 'Current password required when setting new password.',
        },
      });

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({
        ok: false,
        error: { code: 'internal_error', message: 'Something went wrong. Please try again.' },
      });
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(vi.mocked(reportError).mock.calls[0]![1]).toEqual({
        tag: 'actions.auth.password_reset',
      });
      expect(signOut).not.toHaveBeenCalled();
    },
  );

  // ── SP-014: TOTP-enrolled users could never finish a reset ──────────────
  it('steps the AAL1 recovery session up to AAL2 BEFORE updating the password', async () => {
    listFactors.mockResolvedValue({
      data: { totp: [{ id: 'f1', status: 'verified' }] },
      error: null,
    });
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: 'aal1', nextLevel: 'aal2' },
    });

    const res = await completePasswordResetAction({ ...INPUT, totpCode: '123456' });

    expect(res.ok).toBe(true);
    expect(challenge).toHaveBeenCalledWith({ factorId: 'f1' });
    expect(verify).toHaveBeenCalledWith({
      factorId: 'f1',
      challengeId: 'c1',
      code: '123456',
    });
    // GoTrue rejects updateUser({password}) at AAL1 for an enrolled user, so
    // the step-up MUST land first or the reset can never succeed.
    expect(verify.mock.invocationCallOrder[0]!).toBeLessThan(
      updateUser.mock.invocationCallOrder[0]!,
    );
  });

  it('asks for the code (aal2_required) instead of letting GoTrue reject the update', async () => {
    listFactors.mockResolvedValue({
      data: { totp: [{ id: 'f1', status: 'verified' }] },
      error: null,
    });
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: 'aal1', nextLevel: 'aal2' },
    });

    const res = await completePasswordResetAction(INPUT);

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('forbidden');
      expect(res.error.details?.reason).toBe('aal2_required');
    }
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('refuses a wrong TOTP code without rotating the password', async () => {
    listFactors.mockResolvedValue({
      data: { totp: [{ id: 'f1', status: 'verified' }] },
      error: null,
    });
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: 'aal1', nextLevel: 'aal2' },
    });
    verify.mockResolvedValue({
      error: {
        name: 'AuthApiError',
        status: 422,
        code: 'mfa_verification_failed',
        message: 'Invalid TOTP code entered',
      },
    });

    const res = await completePasswordResetAction({ ...INPUT, totpCode: '000000' });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('forbidden');
    expect(updateUser).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it('leaves an UNENROLLED user on the one-step flow (no challenge)', async () => {
    const res = await completePasswordResetAction(INPUT);

    expect(res.ok).toBe(true);
    expect(challenge).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  it('does not block an unenrolled user when the factor list cannot be read', async () => {
    // listFactors is a UX enabler, not the enforcement point — GoTrue itself
    // still refuses an AAL1 update for a genuinely enrolled user. Failing
    // closed here would break password recovery for everyone on a blip.
    listFactors.mockResolvedValue({ data: null, error: { message: 'gotrue down' } });

    const res = await completePasswordResetAction(INPUT);

    expect(res.ok).toBe(true);
    expect(updateUser).toHaveBeenCalledWith({ password: RESET_VALUE });
  });

  // B50 review: when the press goes through, the revoke broadcast and the audit
  // row name the account. Since S77 that account is the one the link's session
  // verified as, read first (no separate account read is made), and the row's
  // address is the one the update answered.
  it.each([
    ['an account with no authenticator', false],
    ['an account with an authenticator, on the press that carries the code', true],
  ])(
    'when the reset goes through, the revoke and the audit row name the link session’s account: %s',
    async (_label, withAuthenticator) => {
      // The link's session verifies as the account the update names.
      linkSession.sub = 'u2';
      if (withAuthenticator) {
        listFactors.mockResolvedValue({
          data: { totp: [{ id: 'f1', status: 'verified' }] },
          error: null,
        });
        getAuthenticatorAssuranceLevel.mockResolvedValue({
          data: { currentLevel: 'aal1', nextLevel: 'aal2' },
        });
      }
      updateUser.mockResolvedValue({
        data: { user: { id: 'u2', email: 'reset-user@example.com' } },
        error: null,
      });

      const res = await completePasswordResetAction(
        withAuthenticator ? { ...INPUT, totpCode: '123456' } : INPUT,
      );

      expect(res).toEqual(RESET_DONE);
      expect(verify).toHaveBeenCalledTimes(withAuthenticator ? 1 : 0);
      expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
      expect(broadcastSessionsRevoked).toHaveBeenCalledWith('u2', {
        keepId: null,
      });
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.password.reset_completed',
          user_id: 'u2',
          metadata: expect.objectContaining({ entity_id: 'u2', email: 'reset-user@example.com' }),
        }),
      );
    },
  );

  // ── B50: GoTrue's refusals of the new password, in plain words ──────────
  // Read by GoTrue's structured code (auth-error-classify.ts), never by its
  // message. A refusal it does not name keeps today's answer (the test above
  // with only a message stays internal_error).
  describe("GoTrue's refusals of the new password (B50)", () => {
    const ASK =
      'Enter the 6-digit code from your authenticator app to finish resetting your password.';
    const AAL_REFUSAL = {
      code: 'insufficient_aal',
      message: 'AAL2 session is required to update email or password when MFA is enabled.',
    };

    function enrolledAtAal1() {
      listFactors.mockResolvedValue({
        data: { totp: [{ id: 'f1', status: 'verified' }] },
        error: null,
      });
      getAuthenticatorAssuranceLevel.mockResolvedValue({
        data: { currentLevel: 'aal1', nextLevel: 'aal2' },
      });
    }

    function expectNothingSignedOut() {
      expect(signOut).not.toHaveBeenCalled();
      expect(broadcastSessionsRevoked).not.toHaveBeenCalled();
    }

    // The factor list is the only way the action knows to ask. When it cannot
    // be read, GoTrue still refuses the update; that refusal now asks too, so
    // the form shows its box on this press rather than the next.
    it('asks for the code when GoTrue refuses the update for want of AAL2', async () => {
      listFactors.mockResolvedValue({ data: null, error: { message: 'gotrue down' } });
      updateUser.mockResolvedValue({ error: AAL_REFUSAL });

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({
        ok: false,
        error: { code: 'forbidden', message: ASK, details: { reason: 'aal2_required' } },
      });
      expectNothingSignedOut();
    });

    it('a code sent while the factor list cannot be read gets the could-not-check words', async () => {
      listFactors.mockResolvedValue({ data: null, error: { message: 'gotrue down' } });
      updateUser.mockResolvedValue({ error: AAL_REFUSAL });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: '123456' });

      expect(res).toEqual({
        ok: false,
        error: {
          code: 'forbidden',
          message: 'Could not check your code just now. Try again.',
          details: { reason: 'aal2_required' },
        },
      });
      expect(challenge).not.toHaveBeenCalled();
      expect(verify).not.toHaveBeenCalled();
      expectNothingSignedOut();
    });

    it('a code accepted, then the same password refused, says so in plain words', async () => {
      enrolledAtAal1();
      updateUser.mockResolvedValue({
        error: {
          code: 'same_password',
          message: 'New password should be different from the old password.',
        },
      });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: '123456' });

      expect(res).toEqual({
        ok: false,
        error: {
          code: 'validation_error',
          message: 'Choose a password that is different from your current one.',
        },
      });
      expect(verify.mock.invocationCallOrder[0]!).toBeLessThan(
        updateUser.mock.invocationCallOrder[0]!,
      );
      expectNothingSignedOut();
    });

    it('a breached password is refused in plain words, and a weak one by the rules', async () => {
      updateUser.mockResolvedValueOnce({
        error: {
          code: 'weak_password',
          message: 'Password is known to be weak and easy to guess, please choose a different one.',
          reasons: ['pwned'],
        },
      });
      const breached = await completePasswordResetAction(INPUT);
      expect(breached).toEqual({
        ok: false,
        error: {
          code: 'validation_error',
          message: 'This password has appeared in a known data breach. Choose a different one.',
        },
      });

      updateUser.mockResolvedValueOnce({
        error: {
          code: 'weak_password',
          message: 'Password should contain at least one character of each kind.',
          reasons: ['characters'],
        },
      });
      const weak = await completePasswordResetAction(INPUT);
      expect(weak).toEqual({
        ok: false,
        error: {
          code: 'validation_error',
          message: 'This password does not meet the password rules. Choose a stronger one.',
        },
      });
      expectNothingSignedOut();
    });

    // A spent or expired link, or a reset finished in another tab that signed
    // this one out: the SDK answers with its own session-missing error, which
    // carries no code.
    it('a press with no session says the link expired', async () => {
      listFactors.mockResolvedValue({ data: null, error: { message: 'Auth session missing!' } });
      updateUser.mockResolvedValue({
        error: { name: 'AuthSessionMissingError', message: 'Auth session missing!', status: 400 },
      });

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({
        ok: false,
        error: {
          code: 'unauthenticated',
          message:
            'That link has expired or was already used. Choose Forgot? on the sign-in page to get a new link by email.',
        },
      });
      expectNothingSignedOut();
    });
  });

  // ── The code step: one budget with the sign-in code, and refused-code rows ──
  // A press with a code spends one attempt of the account's budget at this
  // client address (shared with the sign-in code and the step-up), before
  // GoTrue is asked. Only a code GoTrue judged wrong writes mfa.code_refused,
  // with no organization and never the code.
  describe('the code step', () => {
    const REFUSED = 'That code is not valid. Check your authenticator app and try again.';
    const NOT_CHECKED = 'Could not check your code just now. Try again.';
    const LINK_GONE =
      'That link has expired or was already used. Choose Forgot? on the sign-in page to get a new link by email.';
    const SUBMITTED = '246813';
    const WRONG_CODE = {
      name: 'AuthApiError',
      status: 422,
      code: 'mfa_verification_failed',
      message: 'Invalid TOTP code entered',
    };

    beforeEach(() => {
      listFactors.mockResolvedValue({
        data: { totp: [{ id: 'f1', status: 'verified' }] },
        error: null,
      });
      getAuthenticatorAssuranceLevel.mockResolvedValue({
        data: { currentLevel: 'aal1', nextLevel: 'aal2' },
      });
    });

    // Both buckets of the code budget: the account at this address
    // (mfa-code:) and the account at every address (mfa-code-account:).
    function codeBudgetCalls() {
      return checkRateLimit.mock.calls.filter((c) => /^mfa-code(-account)?:/.test(String(c[0])));
    }

    function refusedRows() {
      return auditInsert.mock.calls
        .map((c) => c[0] as Record<string, unknown>)
        .filter((row) => row.event === 'mfa.code_refused');
    }

    it('a refused code keeps its answer and writes one row on the reset path', async () => {
      verify.mockResolvedValue({ error: WRONG_CODE });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({
        ok: false,
        error: { code: 'forbidden', message: REFUSED, details: { reason: 'aal2_required' } },
      });
      expect(updateUser).not.toHaveBeenCalled();
      expect(refusedRows()).toEqual([
        expect.objectContaining({
          organization_id: null,
          user_id: 'u1',
          metadata: expect.objectContaining({
            entity_id: 'u1',
            path: 'password_reset',
            gotrue_code: 'mfa_verification_failed',
          }),
        }),
      ]);
      expect(JSON.stringify(refusedRows())).not.toContain(SUBMITTED);
    });

    it('spends the account’s code budget at this address, and a spent budget asks GoTrue nothing', async () => {
      await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });
      expect(codeBudgetCalls()).toHaveLength(2);
      expect(codeBudgetCalls()).toEqual(
        expect.arrayContaining([
          ['mfa-code:u1:unknown', 10, 900000, 'closed'],
          ['mfa-code-account:u1', 20, 3600000, 'closed'],
        ]),
      );

      vi.clearAllMocks();
      checkRateLimit.mockImplementation(async (key: string) => ({
        allowed: !key.startsWith('mfa-code:'),
      }));

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({
        ok: false,
        error: {
          code: 'rate_limited',
          message: 'Too many code attempts. Wait a few minutes and try again.',
          // The code in the box is stale after the wait, so the form empties
          // the box (reset-complete-form reads this reason).
          details: { reason: 'aal2_required' },
        },
      });
      expect(challenge).not.toHaveBeenCalled();
      expect(verify).not.toHaveBeenCalled();
      expect(updateUser).not.toHaveBeenCalled();
      // Refused at this address: the account's ceiling at every address is not
      // asked, so the press does not spend it.
      expect(codeBudgetCalls()).toEqual([['mfa-code:u1:unknown', 10, 900000, 'closed']]);
    });

    it('the account’s ceiling across addresses, spent alone, pauses the code step in the same words', async () => {
      checkRateLimit.mockImplementation(async (key: string) => ({
        allowed: !key.startsWith('mfa-code-account:'),
      }));

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({
        ok: false,
        error: {
          code: 'rate_limited',
          message: 'Too many code attempts. Wait a few minutes and try again.',
          details: { reason: 'aal2_required' },
        },
      });
      expect(challenge).not.toHaveBeenCalled();
      expect(verify).not.toHaveBeenCalled();
      expect(updateUser).not.toHaveBeenCalled();
      expect(refusedRows()).toEqual([]);
    });

    it('the press that only asks for the code spends nothing from the code budget', async () => {
      await completePasswordResetAction(INPUT);

      expect(codeBudgetCalls()).toEqual([]);
    });

    // S77: the account is the one the link's session verifies as (the action
    // reads no other account first).
    it('the verified link session names the account for the budget and the row', async () => {
      linkSession.sub = 'u2';
      verify.mockResolvedValue({ error: WRONG_CODE });

      await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(codeBudgetCalls()).toHaveLength(2);
      expect(codeBudgetCalls()).toEqual(
        expect.arrayContaining([
          ['mfa-code:u2:unknown', 10, 900000, 'closed'],
          ['mfa-code-account:u2', 20, 3600000, 'closed'],
        ]),
      );
      expect(refusedRows()).toEqual([expect.objectContaining({ user_id: 'u2' })]);
    });

    it('a check that got no answer says the code was not checked, and writes nothing', async () => {
      verify.mockResolvedValue({
        error: { name: 'AuthRetryableFetchError', status: 503, message: 'Service Unavailable' },
      });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({
        ok: false,
        error: { code: 'forbidden', message: NOT_CHECKED, details: { reason: 'aal2_required' } },
      });
      expect(refusedRows()).toEqual([]);
    });

    it.each(['challenge', 'verify'] as const)(
      'a session gone at the %s says the link expired, and writes nothing',
      async (step) => {
        const gone = {
          name: 'AuthSessionMissingError',
          status: 400,
          message: 'Auth session missing!',
        };
        if (step === 'challenge') challenge.mockResolvedValue({ data: null, error: gone });
        else verify.mockResolvedValue({ error: gone });

        const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

        expect(res).toEqual({ ok: false, error: { code: 'unauthenticated', message: LINK_GONE } });
        expect(refusedRows()).toEqual([]);
        expect(updateUser).not.toHaveBeenCalled();
      },
    );

    // S77: the account is the one the link's session verifies as, read first.
    // With no verified session nothing names an account, and the press is
    // answered as a gone link before anything else (it was the could-not-check
    // words while the code step named the account itself).
    it('when nothing names the account, the code is not checked and nothing is spent', async () => {
      getSession.mockResolvedValue({ data: { session: null }, error: null });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({ ok: false, error: { code: 'unauthenticated', message: LINK_GONE } });
      expect(codeBudgetCalls()).toEqual([]);
      expect(challenge).not.toHaveBeenCalled();
    });

    // S78: the account the budget is spent on, and the row names, is the
    // account the session verifies as AFTER the factor list (the read that can
    // move the session to another account), held to the account the press
    // began with; and the answer counts only while it is still that account.
    it('a session that moved to another account at the factor list spends nothing, is signed out here, and changes nothing', async () => {
      listFactors.mockImplementation(async () => {
        linkSession.sub = 'u2';
        return { data: { totp: [{ id: 'f1', status: 'verified' }] }, error: null };
      });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({ ok: false, error: { code: 'unauthenticated', message: LINK_GONE } });
      expect(codeBudgetCalls()).toEqual([]);
      expect(challenge).not.toHaveBeenCalled();
      expect(refusedRows()).toEqual([]);
      expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
      expect(signOut).not.toHaveBeenCalledWith({ scope: 'global' });
      expect(updateUser).not.toHaveBeenCalled();
    });

    it('a code accepted while the session moved to another account sets no password, and this session is signed out', async () => {
      verify.mockImplementation(async () => {
        linkSession.sub = 'u2';
        return { error: null };
      });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({ ok: false, error: { code: 'unauthenticated', message: LINK_GONE } });
      expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
      expect(updateUser).not.toHaveBeenCalled();
      expect(broadcastSessionsRevoked).not.toHaveBeenCalled();
    });

    // S78: a read that cannot verify the session is not another account: the
    // press is refused with could-not-check words and the link's session
    // stays, so the person can press again.
    it('a session that cannot be verified after the factor list spends nothing and stays signed in', async () => {
      listFactors.mockImplementation(async () => {
        linkSession.verifiable = false;
        return { data: { totp: [{ id: 'f1', status: 'verified' }] }, error: null };
      });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({
        ok: false,
        error: {
          code: 'internal_error',
          message:
            'Could not confirm your reset link just now, so your password was not changed. Try again in a moment.',
        },
      });
      expect(codeBudgetCalls()).toEqual([]);
      expect(challenge).not.toHaveBeenCalled();
      expect(signOut).not.toHaveBeenCalled();
      expect(updateUser).not.toHaveBeenCalled();
    });

    it('a code GoTrue judged while the session could not be verified: not checked, no row, and the link session stays', async () => {
      verify.mockImplementation(async () => {
        linkSession.verifiable = false;
        return { error: null };
      });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({
        ok: false,
        error: { code: 'forbidden', message: NOT_CHECKED, details: { reason: 'aal2_required' } },
      });
      expect(signOut).not.toHaveBeenCalled();
      expect(updateUser).not.toHaveBeenCalled();
      expect(refusedRows()).toEqual([]);
    });

    it("GoTrue's own rate limit is answered as one, and writes nothing", async () => {
      verify.mockResolvedValue({
        error: { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit', message: 'x' },
      });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: SUBMITTED });

      expect(res).toEqual({
        ok: false,
        error: {
          code: 'rate_limited',
          message: 'Too many code checks right now. Wait a minute and try again.',
          details: { reason: 'aal2_required' },
        },
      });
      expect(refusedRows()).toEqual([]);
    });
  });

  // ── S78: the password is set only for the account the press began with ──
  describe('the account is checked again before the password update', () => {
    const LINK_GONE =
      'That link has expired or was already used. Choose Forgot? on the sign-in page to get a new link by email.';

    it('a session that holds another account at the update is refused, signed out here, and nothing changes', async () => {
      listFactors.mockImplementation(async () => {
        linkSession.sub = 'u2';
        return { data: { totp: [] }, error: null };
      });

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({ ok: false, error: { code: 'unauthenticated', message: LINK_GONE } });
      expect(updateUser).not.toHaveBeenCalled();
      expect(signOut).toHaveBeenCalledTimes(1);
      expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
      expect(broadcastSessionsRevoked).not.toHaveBeenCalled();
      expect(auditInsert).not.toHaveBeenCalled();
    });

    const UNCONFIRMED =
      'Could not confirm your reset link just now, so your password was not changed. Try again in a moment.';

    it('a session that cannot be verified at the update changes nothing, and the link session stays', async () => {
      listFactors.mockImplementation(async () => {
        linkSession.verifiable = false;
        return { data: { totp: [] }, error: null };
      });

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({ ok: false, error: { code: 'internal_error', message: UNCONFIRMED } });
      expect(updateUser).not.toHaveBeenCalled();
      expect(signOut).not.toHaveBeenCalled();
      expect(auditInsert).not.toHaveBeenCalled();
    });

    const LINK_GONE_ANSWER = {
      ok: false,
      error: {
        code: 'unauthenticated',
        message:
          'That link has expired or was already used. Choose Forgot? on the sign-in page to get a new link by email.',
      },
    };

    it('an update that answers for another account is reported, that account is signed out everywhere, and its row is written', async () => {
      updateUser.mockResolvedValue({
        data: { user: { id: 'u9', email: 'other@example.test' } },
        error: null,
      });

      const res = await completePasswordResetAction(INPUT);

      // The reset page's own words: a person here may have no working
      // password to sign in again with.
      expect(res).toEqual(LINK_GONE_ANSWER);
      const reports = vi.mocked(reportError).mock.calls.filter(
        (c) => (c[1] as { tag?: string }).tag === 'auth.password_reset_account_changed',
      );
      expect(reports).toHaveLength(1);
      expect(reports[0]![1]).toEqual({ tag: 'auth.password_reset_account_changed', level: 'error' });
      expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
      expect(broadcastSessionsRevoked).toHaveBeenCalledWith('u9', {
        keepId: null,
      });
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.password.reset_completed',
          user_id: 'u9',
          metadata: expect.objectContaining({ account_changed: true }),
        }),
      );
      expect(
        auditInsert.mock.calls.some((c) => (c[0] as { user_id?: string }).user_id === 'u1'),
      ).toBe(false);
    });

    it('an update that answers for another account, when the global sign-out fails: that account is ended in the database and this browser loses its auth cookies', async () => {
      updateUser.mockResolvedValue({
        data: { user: { id: 'u9', email: 'other@example.test' } },
        error: null,
      });
      signOut.mockResolvedValue({
        error: { name: 'AuthRetryableFetchError', message: 'Service Unavailable', status: 503 },
      });
      revokeAllSessionsForUser.mockResolvedValue({ ok: true, sessionIds: [] });
      cookieGetAll.mockReturnValue([
        { name: 'sb-x-auth-token', value: 'a' },
        { name: 'stockpilot-theme', value: 'dark' },
      ]);

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual(LINK_GONE_ANSWER);
      expect(revokeAllSessionsForUser).toHaveBeenCalledTimes(1);
      expect(revokeAllSessionsForUser).toHaveBeenCalledWith('u9');
      expect(cookieSet.mock.calls.map((c) => c[0])).toEqual(['sb-x-auth-token']);
      expect(cookieSet.mock.calls[0]!.slice(1)).toEqual(['', { path: '/', maxAge: 0 }]);
      // The database revoke tells the devices itself when it worked.
      expect(broadcastSessionsRevoked).not.toHaveBeenCalled();
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.password.reset_completed',
          user_id: 'u9',
          metadata: expect.objectContaining({ account_changed: true, database_revoke: 'ok' }),
        }),
      );
    });

    it('control: the verified session is read after the factor list and before the update', async () => {
      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual(RESET_DONE);
      const listed = listFactors.mock.invocationCallOrder[0]!;
      const updated = updateUser.mock.invocationCallOrder[0]!;
      expect(
        getClaims.mock.invocationCallOrder.some((order) => order > listed && order < updated),
      ).toBe(true);
      expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
      expect(signOut).not.toHaveBeenCalledWith({ scope: 'local' });
    });
  });

  // ── S77: a new password is set only from a reset link's session ─────────
  // The session's VERIFIED amr must hold an entry for an emailed link (a reset
  // link, or the invite of a new organization's owner) from the last hour.
  // Any other session is refused in plain words that point a signed-in person
  // to Change password, and nothing is written: no limiter count, no factor
  // read, no update, no sign-out, no row.
  describe('only a session from a reset link sets the password', () => {
    const NEEDS_LINK =
      'A new password can be set here only within an hour of opening the link in your email. Choose Forgot? on the sign-in page to get a new link. If you are signed in, use Change password in Settings → Security.';
    const LINK_GONE =
      'That link has expired or was already used. Choose Forgot? on the sign-in page to get a new link by email.';

    function expectNothingWritten() {
      expect(checkRateLimit).not.toHaveBeenCalled();
      expect(listFactors).not.toHaveBeenCalled();
      expect(updateUser).not.toHaveBeenCalled();
      expect(signOut).not.toHaveBeenCalled();
      expect(broadcastSessionsRevoked).not.toHaveBeenCalled();
      expect(auditInsert).not.toHaveBeenCalled();
    }

    // What the tests vary is the session's amr: the method name and its age.
    // `otp` is what the confirm route's verify writes for every emailed link
    // (every way a person reaches /reset/complete today goes through it);
    // `recovery` and `invite` are the names a code-exchange path would write.
    // The senders and their landings are held elsewhere
    // (lib/auth/password-reset-email, team.password-reset,
    // platform/users.password-reset, the phone's api/v1/auth/password-reset,
    // the QA recovery link, platform-admin's invite, lib/auth/confirm-landing).
    it.each([
      ['an emailed link through the confirm route', 'otp'],
      ['a reset link through a code exchange', 'recovery'],
      ['an invite through a code exchange', 'invite'],
    ])('%s (%s): sets the password', async (_label, method) => {
      linkSession.amr = linkOpened(90, method);

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual(RESET_DONE);
      expect(updateUser).toHaveBeenCalledWith({ password: RESET_VALUE });
      expect(signOut).toHaveBeenCalledWith({ scope: 'global' });
    });

    it('an authenticator code entered after the link: the read before the update holds both, and the password is set', async () => {
      listFactors.mockResolvedValue({
        data: { totp: [{ id: 'f1', status: 'verified' }] },
        error: null,
      });
      verify.mockImplementation(async () => {
        const now = Math.floor(Date.now() / 1000);
        linkSession.amr = [
          { method: 'totp', timestamp: now },
          { method: 'otp', timestamp: now - 90 },
        ];
        return { error: null };
      });

      const res = await completePasswordResetAction({ ...INPUT, totpCode: '123456' });

      expect(res).toEqual(RESET_DONE);
      expect(updateUser).toHaveBeenCalledTimes(1);
    });

    it('a signed-in session that did not come from a reset link is refused, pointed to Change password, and nothing is written', async () => {
      linkSession.amr = [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) - 60 }];

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({ ok: false, error: { code: 'forbidden', message: NEEDS_LINK } });
      expectNothingWritten();
    });

    it.each([
      ['an emailed link opened more than an hour ago', () => linkOpened(3700)],
      [
        'a password sign-in with an authenticator code',
        () => [...linkOpened(60, 'password'), ...linkOpened(30, 'totp')],
      ],
      ['an authenticator code alone', () => linkOpened(60, 'totp')],
      ['methods without times', () => ['otp']],
      ['no amr at all', () => undefined],
    ])('%s is refused the same way', async (_label, amr) => {
      linkSession.amr = amr();

      const res = await completePasswordResetAction({ ...INPUT, totpCode: '123456' });

      expect(res).toEqual({ ok: false, error: { code: 'forbidden', message: NEEDS_LINK } });
      expectNothingWritten();
      expect(challenge).not.toHaveBeenCalled();
    });

    it('only verified claims count: a stored token that does not verify is refused as a gone link, and nothing is written', async () => {
      getClaims.mockResolvedValue({
        data: null,
        error: { name: 'AuthInvalidJwtError', message: 'Invalid JWT signature' },
      });

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({ ok: false, error: { code: 'unauthenticated', message: LINK_GONE } });
      expectNothingWritten();
    });

    it('with no session at all, says the link expired, and nothing is written', async () => {
      getSession.mockResolvedValue({ data: { session: null }, error: null });

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({ ok: false, error: { code: 'unauthenticated', message: LINK_GONE } });
      expectNothingWritten();
    });

    it('the link entry is read again right before the update: a session without it by then is refused, and nothing changes', async () => {
      listFactors.mockImplementation(async () => {
        linkSession.amr = [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }];
        return { data: { totp: [] }, error: null };
      });

      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual({ ok: false, error: { code: 'forbidden', message: NEEDS_LINK } });
      expect(updateUser).not.toHaveBeenCalled();
      expect(signOut).not.toHaveBeenCalled();
      expect(auditInsert).not.toHaveBeenCalled();
    });

    it('an account with an authenticator: the link session still needs its code first', async () => {
      listFactors.mockResolvedValue({
        data: { totp: [{ id: 'f1', status: 'verified' }] },
        error: null,
      });

      const asked = await completePasswordResetAction(INPUT);
      expect(asked).toMatchObject({
        ok: false,
        error: { code: 'forbidden', details: { reason: 'aal2_required' } },
      });
      expect(updateUser).not.toHaveBeenCalled();

      const done = await completePasswordResetAction({ ...INPUT, totpCode: '123456' });
      expect(done).toEqual(RESET_DONE);
      expect(verify.mock.invocationCallOrder[0]!).toBeLessThan(
        updateUser.mock.invocationCallOrder[0]!,
      );
    });
  });

  // ── When the global sign-out itself returns an error ─────────────────────
  // auth-js returns the failure rather than throwing, and nothing read it: the
  // password changed but every other session of the account stayed alive, and
  // when the recovery session could not be loaded this browser kept it too.
  describe('when the global sign-out returns an error', () => {
    const GOTRUE_DOWN = {
      name: 'AuthRetryableFetchError',
      message: 'Service Unavailable',
      status: 503,
    };

    beforeEach(() => {
      signOut.mockResolvedValue({ error: GOTRUE_DOWN });
      revokeAllSessionsForUser.mockResolvedValue({ ok: true, sessionIds: [] });
      cookieGetAll.mockReturnValue([
        { name: 'sb-x-auth-token', value: 'a' },
        { name: 'sb-x-auth-token.0', value: 'b' },
        { name: 'stockpilot-theme', value: 'dark' },
      ]);
    });

    it("ends the account's sessions in the database, expires this browser's auth cookies and records it", async () => {
      const res = await completePasswordResetAction(INPUT);

      expect(res).toEqual(RESET_DONE);
      expect(revokeAllSessionsForUser).toHaveBeenCalledTimes(1);
      expect(revokeAllSessionsForUser).toHaveBeenCalledWith('u1');
      // The database revoke tells the devices itself when it worked.
      expect(broadcastSessionsRevoked).not.toHaveBeenCalled();
      expect(cookieSet.mock.calls.map((c) => c[0]).sort()).toEqual([
        'sb-x-auth-token',
        'sb-x-auth-token.0',
      ]);
      for (const call of cookieSet.mock.calls) {
        expect(call.slice(1)).toEqual(['', { path: '/', maxAge: 0 }]);
      }
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.password.reset_completed',
          user_id: 'u1',
          metadata: expect.objectContaining({
            revoke_error: 'AuthRetryableFetchError',
            database_revoke: 'ok',
          }),
        }),
      );
      expect(reportError).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          tag: 'auth.password_reset_revoke_failed',
          extra: expect.objectContaining({ database_revoke: 'ok' }),
        }),
      );
      expect(JSON.stringify(vi.mocked(reportError).mock.calls)).not.toContain(
        'Service Unavailable',
      );
    });

    it('when the database revoke fails too, still tells every device and records both', async () => {
      revokeAllSessionsForUser.mockResolvedValue({ ok: false, sessionIds: [] });

      await completePasswordResetAction(INPUT);

      expect(broadcastSessionsRevoked).toHaveBeenCalledWith('u1', {
        keepId: null,
      });
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.password.reset_completed',
          metadata: expect.objectContaining({
            revoke_error: 'AuthRetryableFetchError',
            database_revoke: 'failed',
          }),
        }),
      );
    });

    it('a sign-out that answers records that no database revoke was needed', async () => {
      signOut.mockResolvedValue({ error: null });

      await completePasswordResetAction(INPUT);

      expect(revokeAllSessionsForUser).not.toHaveBeenCalled();
      expect(cookieSet).not.toHaveBeenCalled();
      expect(auditInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.password.reset_completed',
          metadata: expect.objectContaining({ revoke_error: null, database_revoke: 'not_needed' }),
        }),
      );
    });
  });
});
