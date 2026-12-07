import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Guard for the GHOST SESSION bug (SP-058).
 *
 * verifyPasswordSideChannel proves a password by running GoTrue's password
 * grant on an ISOLATED client. `persistSession: false` only suppresses
 * CLIENT-side storage — GoTrue still mints a real session server-side
 * (`auth.sessions` row + live refresh token) for every successful check.
 * Nothing ever revoked it, so each email-change request, ownership transfer,
 * MFA enroll-verify and recovery-code consume left an orphan session behind.
 * `list_my_sessions` (mig 0213/0214) returns EVERY auth.sessions row for
 * auth.uid() with no filter, so those ghosts show up in Settings → Security
 * alongside the user's real devices and mislead "sign out other devices".
 *
 * These tests pin the cleanup: on success the helper MUST revoke the session
 * it just minted, and it must do so with scope 'local' (which POSTs
 * /logout?scope=local with the ghost's own JWT — it revokes ONLY that
 * session, never the caller's SSR cookie session or the user's real devices).
 */

const refs = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
  createClient: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => {
    refs.createClient(...args);
    return {
      auth: {
        signInWithPassword: (...a: unknown[]) => refs.signInWithPassword(...a),
        signOut: (...a: unknown[]) => refs.signOut(...a),
      },
    };
  },
}));

vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
  },
}));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));

import { reportError } from '@/lib/error-reporter';

import { verifyPasswordSideChannel } from './verify-password';

describe('verifyPasswordSideChannel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    refs.signInWithPassword.mockResolvedValue({
      data: { session: { access_token: 'jwt', user: { id: 'u1' } } },
      error: null,
    });
    refs.signOut.mockResolvedValue({ error: null });
  });

  it('builds an isolated, non-persisting client', async () => {
    await verifyPasswordSideChannel('u@example.test', 'pw', 'u1');
    expect(refs.createClient).toHaveBeenCalledWith(
      'https://example.supabase.co',
      'anon-key',
      expect.objectContaining({
        auth: expect.objectContaining({ persistSession: false }),
      }),
    );
  });

  it('revokes the session the password grant just minted (no ghost row)', async () => {
    const res = await verifyPasswordSideChannel('u@example.test', 'pw', 'u1');

    expect(res).toEqual({ ok: true });
    // scope 'local' — revoke ONLY the ghost. 'global'/'others' would evict the
    // user's real devices mid-flow, which is exactly the harm we are fixing.
    expect(refs.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(refs.signOut).toHaveBeenCalledTimes(1);
  });

  it('refuses a password that belongs to another account than the one named, and still revokes its session', async () => {
    refs.signInWithPassword.mockResolvedValue({
      data: { session: { access_token: 'jwt', user: { id: 'someone-else' } } },
      error: null,
    });
    const res = await verifyPasswordSideChannel('other@example.test', 'pw', 'u1');
    expect(res).toEqual({
      ok: false,
      reason: 'invalid_password',
      message: 'Password is incorrect.',
    });
    expect(refs.signOut).toHaveBeenCalledWith({ scope: 'local' });
    // One warning, fixed words, nothing about the accounts.
    expect(reportError).toHaveBeenCalledTimes(1);
    const [err, ctx] = vi.mocked(reportError).mock.calls[0]!;
    expect(ctx).toEqual({ tag: 'auth.verify_password.other_account', level: 'warning' });
    expect(JSON.stringify([(err as Error).message, ctx])).not.toMatch(
      /example\.test|someone-else|u1/,
    );
  });

  it('refuses when the sign-in names no account at all', async () => {
    refs.signInWithPassword.mockResolvedValue({ data: {}, error: null });
    const res = await verifyPasswordSideChannel('u@example.test', 'pw', 'u1');
    expect(res).toMatchObject({ ok: false, reason: 'invalid_password' });
  });

  it('accepts the account named (the user of the grant, as GoTrue answers it)', async () => {
    refs.signInWithPassword.mockResolvedValue({
      data: { user: { id: 'u1' }, session: null },
      error: null,
    });
    expect(await verifyPasswordSideChannel('u@example.test', 'pw', 'u1')).toEqual({ ok: true });
  });

  it('does not attempt a sign-out when the password was wrong', async () => {
    refs.signInWithPassword.mockResolvedValue({
      data: { session: null },
      error: { message: 'Invalid login credentials' },
    });

    const res = await verifyPasswordSideChannel('u@example.test', 'bad', 'u1');

    expect(res).toEqual({
      ok: false,
      reason: 'invalid_password',
      message: 'Password is incorrect.',
    });
    expect(refs.signOut).not.toHaveBeenCalled();
  });

  it('still reports ok when the cleanup sign-out fails (best-effort)', async () => {
    refs.signOut.mockRejectedValue(new Error('gotrue 503'));

    // A failed cleanup must never turn a VERIFIED password into a failure —
    // a leaked ghost is the pre-fix status quo, a false "password incorrect"
    // would block the user out of email change / MFA enroll entirely.
    await expect(verifyPasswordSideChannel('u@example.test', 'pw', 'u1')).resolves.toEqual({
      ok: true,
    });
  });

  // S31: the message used to be the thrown error's own text, and the MFA,
  // recovery-code, ownership-transfer and email-change actions answer it as
  // it is. It is the fixed sentence now, and the error goes to the report.
  it('reports internal_error (not invalid_password) when the client throws, in plain words', async () => {
    const thrown = new Error('getaddrinfo ENOTFOUND example.supabase.co');
    refs.signInWithPassword.mockRejectedValue(thrown);

    const res = await verifyPasswordSideChannel('u@example.test', 'pw', 'u1');

    expect(res).toEqual({
      ok: false,
      reason: 'internal_error',
      message: 'Could not verify your current password. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(thrown, { tag: 'auth.verify_password' });
  });
});
