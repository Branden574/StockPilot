import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The invite sign-up's password (docket D3a): the action checks the shared
 * rule (packages/core passwordSchema: 8 to 72 characters, a lowercase letter,
 * an uppercase letter, a number), as the reset and the change do, and when
 * GoTrue's createUser still refuses, the person reads fixed plain words, read
 * by GoTrue's code only (auth-error-classify.ts), never GoTrue's text (S31).
 */

const h = vi.hoisted(() => ({ adminClient: null as unknown }));

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn(() => h.adminClient) }));
const signInWithPassword = vi.fn(async (_creds: unknown) => ({ data: {}, error: null as unknown }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'user-agent': 'vitest-agent' }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({ auth: { signInWithPassword } })),
}));
vi.mock('@/lib/auth/session', () => ({ requireSession: vi.fn() }));
vi.mock('@/lib/auth/mfa-factors', () => ({
  readMfaFactorList: vi.fn(async () => ({ all: [] })),
  factorsOf: vi.fn(() => []),
}));
vi.mock('@/server/services/team', () => ({
  TeamService: { forCurrentUser: vi.fn() },
  acceptInviteWithToken: vi.fn(async () => ({ organizationId: 'org-1' })),
}));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  withContext: vi.fn(),
  assertPermission: vi.fn(),
  assertCurrentAal2: vi.fn(async () => {}),
}));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/lib/auth/password-reset-email', () => ({ sendPasswordResetEmail: vi.fn() }));
vi.mock('@/lib/auth/verify-password', () => ({ verifyPasswordSideChannel: vi.fn() }));
vi.mock('@/lib/auth/platform-admin', () => ({ isPlatformAdmin: vi.fn(() => false) }));
vi.mock('@/lib/env', async () => {
  const { INVITE_CODE_TEST_SIGNER } = await import('@/test/invite-signup-code');
  return {
    env: {
      SUPABASE_SERVICE_ROLE_KEY: INVITE_CODE_TEST_SIGNER,
      NEXT_PUBLIC_APP_URL: 'https://app.example.test',
    },
  };
});
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, resetAt: 0 })),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { reportError } from '@/lib/error-reporter';
import { inviteCodeFor } from '@/test/invite-signup-code';
import { makeSupabaseStub } from '@/test/supabase-mock';

import { acceptInviteWithSignupAction } from './team';

const TOKEN = 'invite-token-member-01';
// The emailed sign-up code, signed under the test key for this invite and address.
const CODE = inviteCodeFor('invite-1', 'new.member@example.test');
// Made-up values under neutral names.
const GOOD_VALUE = 'Sample-Value9';
const IN_A_WEEK = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const UNEXPECTED = { code: 'internal_error', message: 'Something went wrong. Please try again.' };
const RULES = 'This password does not meet the password rules. Choose a stronger one.';
const BREACHED = 'This password has appeared in a known data breach. Choose a different one.';
/** Provider text that must never reach the person. */
const PROVIDER_TEXT = 'Password should contain at least one character of each: abcdefg';

let createUser: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  const stub = makeSupabaseStub({
    'organization_invites.select': {
      data: {
        id: 'invite-1',
        organization_id: 'org-1',
        email: 'new.member@example.test',
        accepted_at: null,
        expires_at: IN_A_WEEK(),
      },
      error: null,
    },
    'rpc:auth_user_exists_by_email': { data: false, error: null },
    'user_profiles.upsert': { data: null, error: null },
  });
  createUser = vi.fn(async (attrs: { email: string }) => ({
    data: { user: { id: 'new-user', email: attrs.email } },
    error: null as unknown,
  }));
  stub.client.auth.admin = { createUser };
  h.adminClient = stub.client;
});

describe('acceptInviteWithSignupAction: the shared password rule', () => {
  it.each([
    ['password1', 'Include an uppercase letter'],
    ['PASSWORD1', 'Include a lowercase letter'],
    ['Passwordx', 'Include a number'],
    [`Aa1${'x'.repeat(70)}`, 'Too long'],
  ])('refuses %s before any account is made', async (value, words) => {
    const res = await acceptInviteWithSignupAction({ token: TOKEN, password: value, ...CODE });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: words } });
    expect(createUser).not.toHaveBeenCalled();
  });

  it('accepts a password that meets the rule (control)', async () => {
    const res = await acceptInviteWithSignupAction({ token: TOKEN, password: GOOD_VALUE, ...CODE });
    expect(res).toEqual({ ok: true, data: { organizationId: 'org-1' } });
    expect(createUser).toHaveBeenCalledWith(expect.objectContaining({ password: GOOD_VALUE }));
  });
});

describe("acceptInviteWithSignupAction: createUser's refusals in plain words", () => {
  function refuse(error: Record<string, unknown>) {
    createUser.mockResolvedValueOnce({ data: { user: null }, error });
  }

  it("a weak password says the reset's rules sentence, never GoTrue's text", async () => {
    refuse({
      name: 'AuthWeakPasswordError',
      code: 'weak_password',
      status: 422,
      reasons: ['characters'],
      message: PROVIDER_TEXT,
    });
    const res = await acceptInviteWithSignupAction({ token: TOKEN, password: GOOD_VALUE, ...CODE });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: RULES } });
    expect(JSON.stringify(res)).not.toContain(PROVIDER_TEXT);
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("a password found in a known breach says the reset's breach sentence", async () => {
    refuse({
      name: 'AuthWeakPasswordError',
      code: 'weak_password',
      status: 422,
      reasons: ['pwned'],
      message: PROVIDER_TEXT,
    });
    const res = await acceptInviteWithSignupAction({ token: TOKEN, password: GOOD_VALUE, ...CODE });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: BREACHED } });
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it('an address that got an account since the check says the existing-account answer', async () => {
    refuse({ code: 'email_exists', status: 422, message: PROVIDER_TEXT });
    const res = await acceptInviteWithSignupAction({ token: TOKEN, password: GOOD_VALUE, ...CODE });
    expect(res).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(JSON.stringify(res)).not.toContain(PROVIDER_TEXT);
  });

  it('any other refusal says the fixed sentence and is reported', async () => {
    refuse({ code: 'unexpected_failure', status: 500, message: PROVIDER_TEXT });
    const res = await acceptInviteWithSignupAction({ token: TOKEN, password: GOOD_VALUE, ...CODE });
    expect(res).toEqual({ ok: false, error: UNEXPECTED });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]![1]).toEqual({
      tag: 'actions.team.invite_signup',
      organizationId: 'org-1',
    });
  });
});
