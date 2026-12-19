// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Recover account access, as the console's Server Action: the service's
 * answer becomes the administrator's sentence. Made-up people only.
 */

const h = vi.hoisted(() => ({ recover: vi.fn() }));
vi.mock('@/server/services/platform/account-recovery', () => ({ recoverAccountAccess: h.recover }));

import { recoverAccountAccessAction } from './account-recovery';

const INPUT = {
  targetUserId: '0f100000-0000-4000-8000-0000000000c3',
  confirmEmail: 'riley@example.test',
};
const FULL = {
  authenticatorsRemoved: 1,
  passkeysRemoved: null,
  authenticatorLeft: false,
  recoveryCodesCleared: 10,
  sessionsEnded: true,
  emailSent: true,
  emailNotSentReason: null,
  recorded: true,
  accountLogged: true,
};
const done = (over: Record<string, unknown> = {}) => ({
  ok: true,
  changed: true,
  email: 'riley@example.test',
  steps: { ...FULL, ...over },
});

beforeEach(() => vi.clearAllMocks());

describe('recoverAccountAccessAction', () => {
  it('hands its input to the service unchanged', async () => {
    h.recover.mockResolvedValue({ ok: true, changed: false });
    await recoverAccountAccessAction(INPUT);
    expect(h.recover).toHaveBeenCalledWith(INPUT);
  });

  it('a stale second step answers aal2_required so the code is asked in place', async () => {
    h.recover.mockResolvedValue({ ok: false, code: 'not_authorized', stepUp: true });
    const res = await recoverAccountAccessAction(INPUT);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('forbidden');
      expect(res.error.details).toMatchObject({ reason: 'aal2_required' });
    }
  });

  it.each([
    ['not_authorized', 'forbidden', 'Not authorized.'],
    ['own_account', 'forbidden', 'This is not used on your own account'],
    ['email_mismatch', 'validation_error', "not this account's sign-in email"],
    ['rate_limited', 'validation_error', 'Too many recoveries'],
    ['passkeys_not_removed', 'internal_error', 'nothing else was changed'],
    ['authenticators_not_removed', 'internal_error', 'was not signed out'],
  ])('a refusal %s answers %s', async (code, transport, words) => {
    h.recover.mockResolvedValue({ ok: false, code });
    const res = await recoverAccountAccessAction(INPUT);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe(transport);
      expect(res.error.message).toContain(words);
    }
  });

  it('an account with no authenticator answers a clear sentence and says nothing changed', async () => {
    h.recover.mockResolvedValue({ ok: true, changed: false });
    const res = await recoverAccountAccessAction(INPUT);
    expect(res).toMatchObject({ ok: true, data: { changed: false, complete: true } });
    if (res.ok) expect(res.data.message).toContain('nothing was changed');
  });

  it('a clean recovery says each step and is complete', async () => {
    h.recover.mockResolvedValue(done());
    const res = await recoverAccountAccessAction(INPUT);
    expect(res).toMatchObject({ ok: true, data: { changed: true, complete: true } });
    if (res.ok) {
      expect(res.data.message).toContain('Removed 1 authenticator.');
      expect(res.data.message).toContain('Signed out everywhere.');
      expect(res.data.message).toContain('An email was sent to riley@example.test.');
    }
  });

  it('a sign-out that failed after the removal is said, and is not complete', async () => {
    h.recover.mockResolvedValue(done({ sessionsEnded: false }));
    const res = await recoverAccountAccessAction(INPUT);
    expect(res).toMatchObject({ ok: true, data: { changed: true, complete: false } });
    if (res.ok) {
      expect(res.data.message).toContain('Removed 1 authenticator.');
      expect(res.data.message).toContain('sessions could NOT be ended');
      expect(res.data.message).not.toContain('Signed out everywhere');
    }
  });

  it('a mail that failed is said, with what to do', async () => {
    h.recover.mockResolvedValue(done({ emailSent: false, emailNotSentReason: 'send_failed' }));
    const res = await recoverAccountAccessAction(INPUT);
    expect(res).toMatchObject({ ok: true, data: { complete: false } });
    if (res.ok) expect(res.data.message).toContain('could NOT be sent');
  });

  it('an authenticator left: says no email was sent because of it, and to press again', async () => {
    h.recover.mockResolvedValue(
      done({ authenticatorLeft: true, emailSent: false, emailNotSentReason: 'authenticator_left' }),
    );
    const res = await recoverAccountAccessAction(INPUT);
    expect(res).toMatchObject({ ok: true, data: { complete: false } });
    if (res.ok) {
      expect(res.data.message).toContain('No email was sent to riley@example.test because an authenticator is still on the account');
      expect(res.data.message).toContain('press Recover account access again');
      expect(res.data.message).not.toContain('could NOT be sent');
    }
  });

  it('an authenticator left, recovery codes not deleted and records not written are each named', async () => {
    h.recover.mockResolvedValue(
      done({
        authenticatorLeft: true,
        recoveryCodesCleared: null,
        recorded: false,
        accountLogged: false,
      }),
    );
    const res = await recoverAccountAccessAction(INPUT);
    expect(res).toMatchObject({ ok: true, data: { complete: false } });
    if (res.ok) {
      expect(res.data.message).toContain('An authenticator could NOT be removed');
      expect(res.data.message).toContain('recovery codes could NOT be deleted');
      expect(res.data.message).toContain('platform audit trail');
      expect(res.data.message).toContain('audit log');
    }
  });

  it('counts passkeys beside authenticators', async () => {
    h.recover.mockResolvedValue(done({ authenticatorsRemoved: 2, passkeysRemoved: 1 }));
    const res = await recoverAccountAccessAction(INPUT);
    if (res.ok) expect(res.data.message).toContain('Removed 2 authenticators and 1 passkey.');
  });
});
