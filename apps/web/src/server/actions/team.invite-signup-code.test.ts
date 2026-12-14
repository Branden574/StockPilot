import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Invite sign-up confirms a code sent to the invited address.
 *
 * An account is made by invite sign-up only after the six-digit code emailed
 * to the invited address is entered. The real pure module
 * (lib/auth/invite-signup-code.ts) and the real credential module
 * (server/lib/invite-signup-credential.ts) run here, under a test key. The
 * service-role client, the cookie client, the invite acceptance, the limiter,
 * the mailer and the error reporter are stand-ins.
 */

const h = vi.hoisted(() => ({
  inviteOrg: '44444444-4444-4444-8444-444444444444',
  allowlist: '',
  invites: [] as Array<Record<string, unknown>>,
  accounts: new Set<string>(),
  adminClient: null as unknown,
  /** Keys the limiter refuses (exact), or every key when `refuseAll`. */
  refused: new Set<string>(),
  refuseAll: false,
  limiterCalls: [] as Array<{ key: string; limit: number; windowMs: number; mode?: string }>,
  /** What the mailer answers. */
  mail: { ok: true as boolean, id: 'mail-1' as string | undefined },
  /** Every call order, to prove "asked before the work". */
  order: [] as string[],
}));

vi.mock('@/lib/env', async () => {
  const { INVITE_CODE_TEST_SIGNER } = await import('@/test/invite-signup-code');
  return {
    env: {
      NEXT_PUBLIC_APP_URL: 'https://app.example.test',
      SUPABASE_SERVICE_ROLE_KEY: INVITE_CODE_TEST_SIGNER,
      get STOCKPILOT_PLATFORM_ADMIN_EMAILS() {
        return h.allowlist;
      },
    },
  };
});
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn(() => h.adminClient) }));
const signInWithPassword = vi.fn(async (_creds: unknown) => ({ data: {}, error: null }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'user-agent': 'vitest-agent' }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({ auth: { signInWithPassword } })),
}));
vi.mock('@/lib/auth/session', () => ({ requireSession: vi.fn() }));
vi.mock('@/server/services/team', () => ({
  TeamService: { forCurrentUser: vi.fn() },
  acceptInviteWithToken: vi.fn(async () => ({ organizationId: h.inviteOrg })),
}));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  withContext: vi.fn(),
  assertPermission: vi.fn(),
  assertCurrentAal2: vi.fn(),
}));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/lib/auth/password-reset-email', () => ({ sendPasswordResetEmail: vi.fn() }));
vi.mock('@/lib/auth/verify-password', () => ({ verifyPasswordSideChannel: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async (key: string, limit: number, windowMs: number, mode?: string) => {
    h.limiterCalls.push({ key, limit, windowMs, mode });
    h.order.push(`limit:${key}`);
    const allowed = !(h.refuseAll || h.refused.has(key));
    return { allowed, count: allowed ? 1 : limit, resetAt: 0 };
  }),
}));
const sendEmail = vi.fn(
  async (_m: { to: string; subject: string; html: string; text: string; from?: string }) => {
    h.order.push('email');
    return { ...h.mail };
  },
);
vi.mock('@/lib/email/resend', () => ({ sendEmail: (m: Parameters<typeof sendEmail>[0]) => sendEmail(m) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { signInviteSignupChallenge } from '@/lib/auth/invite-signup-code';
import { INVITE_CODE_TEST_SIGNER } from '@/test/invite-signup-code';
import { reportError } from '@/lib/error-reporter';
import { acceptInviteWithToken } from '@/server/services/team';
import { makeSupabaseStub, servedLikePostgrest, type SupabaseStub } from '@/test/supabase-mock';

import { acceptInviteWithSignupAction, sendInviteSignupCodeAction } from './team';

const INVITE_ORG = h.inviteOrg;

const CHOSEN_VALUE = 'Chosen-by-the-invitee1';
const ADMIN_EMAIL = 'platform-admin@example.test';
const INVITE_REF = 'invite-token-member-01';
const INVITE_REF_B = 'invite-token-member-02';
const INVITE_ID = '55555555-5555-4555-8555-555555555551';
const INVITE_B_ID = '55555555-5555-4555-8555-555555555552';
const ADDRESS = 'new.member@example.test';
const IN_A_WEEK = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

const INVALID = 'That code is not valid. Check the email we sent you and try again.';
const EXPIRED = 'That code has expired. Send a new code and try again.';
const SEND_BY_INVITE = `invite-signup-send:invite:${INVITE_ID}`;
const CHECK_BY_INVITE = `invite-signup-check:invite:${INVITE_ID}`;
const LIMIT = 'Too many attempts. Try again later.';

let stub: SupabaseStub;
let createUser: ReturnType<typeof vi.fn>;
let logs: string[];

function invite(id: string, token: string, email: string, over: Record<string, unknown> = {}) {
  h.invites.push({
    id,
    organization_id: INVITE_ORG,
    email,
    accepted_at: null,
    expires_at: IN_A_WEEK(),
    revoked_at: null,
    token,
    ...over,
  });
}

/** The six digits in the last email sent. */
function sentCode(): string {
  const text = sendEmail.mock.calls.at(-1)?.[0]?.text ?? '';
  const m = text.match(/^([0-9]{6})$/m);
  if (!m) throw new Error('no code in the last email');
  return m[1]!;
}

/** Asks for a code for `token` and answers the challenge and the code. */
async function askForCode(token = INVITE_REF) {
  const res = await sendInviteSignupCodeAction({ token });
  if (!res.ok) throw new Error(`send refused: ${res.error.message}`);
  return { challenge: res.data.challenge, code: sentCode() };
}

function expectNoAccount() {
  expect(createUser).not.toHaveBeenCalled();
  expect(stub.fromCalls).not.toContain('user_profiles');
  expect(signInWithPassword).not.toHaveBeenCalled();
  expect(acceptInviteWithToken).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  h.allowlist = ADMIN_EMAIL;
  h.invites = [];
  h.accounts = new Set();
  h.refused = new Set();
  h.refuseAll = false;
  h.limiterCalls = [];
  h.order = [];
  h.mail = { ok: true, id: 'mail-1' };
  stub = makeSupabaseStub({
    'organization_invites.select': servedLikePostgrest(() => h.invites),
    'organizations.select': { data: { name: 'Example Workspace' }, error: null },
    'rpc:auth_user_exists_by_email': (call) => ({
      data: h.accounts.has((call.args[0]![0] as { p_email: string }).p_email),
      error: null,
    }),
  });
  createUser = vi.fn(async (attrs: { email: string }) => {
    h.order.push('createUser');
    return { data: { user: { id: 'new-user', email: attrs.email } }, error: null };
  });
  stub.client.auth.admin = { createUser };
  h.adminClient = stub.client;
  logs = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
      logs.push(JSON.stringify(a));
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('acceptInviteWithSignupAction makes no account without a valid code', () => {
  beforeEach(() => invite(INVITE_ID, INVITE_REF, ADDRESS));

  it('no code and no challenge: the invalid sentence, no account', async () => {
    const res = await acceptInviteWithSignupAction({ token: INVITE_REF, password: CHOSEN_VALUE });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: INVALID } });
    expectNoAccount();
  });

  it('a code with no challenge, and a challenge with no code: the invalid sentence', async () => {
    const { challenge, code } = await askForCode();
    for (const input of [{ code }, { challenge }, { code: '', challenge }]) {
      const res = await acceptInviteWithSignupAction({ token: INVITE_REF, password: CHOSEN_VALUE, ...input });
      expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: INVALID } });
    }
    expectNoAccount();
  });

  it('the wrong code: the invalid sentence, no account', async () => {
    const { challenge, code } = await askForCode();
    const wrong = code === '000000' ? '000001' : '000000';
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      code: wrong,
      challenge,
    });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: INVALID } });
    expectNoAccount();
  });

  it('a text that is not six digits, and a challenge nobody signed: the invalid sentence', async () => {
    const { challenge, code } = await askForCode();
    for (const input of [
      { code: ` ${code}`, challenge },
      { code: `${code}0`, challenge },
      { code, challenge: `${challenge}x` },
      { code, challenge: 'v1.not-a-challenge' },
    ]) {
      const res = await acceptInviteWithSignupAction({ token: INVITE_REF, password: CHOSEN_VALUE, ...input });
      expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: INVALID } });
    }
    expectNoAccount();
  });

  it("another invite's code and challenge, for another address: the invalid sentence", async () => {
    invite(INVITE_B_ID, INVITE_REF_B, 'someone.else@example.test');
    const other = await askForCode(INVITE_REF_B);
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      code: other.code,
      challenge: other.challenge,
    });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: INVALID } });
    expectNoAccount();
  });

  it("another invite's code and challenge, for the same address: the invalid sentence", async () => {
    invite(INVITE_B_ID, INVITE_REF_B, ADDRESS);
    const other = await askForCode(INVITE_REF_B);
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      code: other.code,
      challenge: other.challenge,
    });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: INVALID } });
    expectNoAccount();
  });

  it('a code signed for this invite but another address: the invalid sentence', async () => {
    const signed = signInviteSignupChallenge(INVITE_CODE_TEST_SIGNER, {
      inviteId: INVITE_ID,
      email: 'someone.else@example.test',
      code: '123456',
      now: new Date(),
    })!;
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      code: '123456',
      challenge: signed.challenge,
    });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: INVALID } });
    expectNoAccount();
  });

  it('a code past its ten minutes: the expired sentence, no account', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
    const { challenge, code } = await askForCode();
    vi.setSystemTime(new Date('2026-12-14T12:10:01Z'));
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      code,
      challenge,
    });
    expect(res).toEqual({ ok: false, error: { code: 'validation_error', message: EXPIRED } });
    expectNoAccount();
  });

  it('the code emailed for this invite, in time: the account is made', async () => {
    const { challenge, code } = await askForCode();
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      fullName: 'New Member',
      code,
      challenge,
    });
    expect(res).toEqual({ ok: true, data: { organizationId: INVITE_ORG } });
    expect(createUser).toHaveBeenCalledWith(
      expect.objectContaining({ email: ADDRESS, password: CHOSEN_VALUE, email_confirm: true }),
    );
    expect(acceptInviteWithToken).toHaveBeenCalledWith(INVITE_REF, 'new-user');
  });

  it('the check comes after the invite checks: a refused invite answers as before, with a valid code', async () => {
    const { challenge, code } = await askForCode();
    h.accounts.add(ADDRESS);
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      code,
      challenge,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expectNoAccount();
  });
});

describe('the code checks are limited, closed, and asked before the account is made', () => {
  beforeEach(() => invite(INVITE_ID, INVITE_REF, ADDRESS));

  async function tryCode() {
    const { challenge, code } = await askForCode();
    h.limiterCalls = [];
    h.order = [];
    return acceptInviteWithSignupAction({ token: INVITE_REF, password: CHOSEN_VALUE, code, challenge });
  }

  it('counts five an hour per invite and ten a day per invited address, closed', async () => {
    await tryCode();
    const checks = h.limiterCalls.filter((c) => c.key.startsWith('invite-signup-check:'));
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatchObject({
      key: CHECK_BY_INVITE,
      limit: 5,
      windowMs: 60 * 60_000,
      mode: 'closed',
    });
    expect(checks[1]).toMatchObject({ limit: 10, windowMs: 24 * 60 * 60_000, mode: 'closed' });
    expect(checks[1]!.key).toMatch(/^invite-signup-check:address:[0-9a-f]{64}$/);
    expect(checks[1]!.key).not.toContain('example');
    expect(h.order.indexOf(`limit:${checks[0]!.key}`)).toBeLessThan(h.order.indexOf('createUser'));
    expect(h.order.indexOf(`limit:${checks[1]!.key}`)).toBeLessThan(h.order.indexOf('createUser'));
  });

  it('refuses when the invite is over its hour, with a right code, and makes no account', async () => {
    h.refused.add(CHECK_BY_INVITE);
    const res = await tryCode();
    expect(res).toEqual({ ok: false, error: { code: 'rate_limited', message: LIMIT } });
    expectNoAccount();
  });

  it('refuses when the address is over its day, with a right code, and makes no account', async () => {
    const { challenge, code } = await askForCode();
    const addressKey = h.limiterCalls
      .map((c) => c.key)
      .find((k) => k.startsWith('invite-signup-send:address:'))!
      .replace('send', 'check');
    h.refused.add(addressKey);
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      code,
      challenge,
    });
    expect(res).toEqual({ ok: false, error: { code: 'rate_limited', message: LIMIT } });
    expectNoAccount();
  });

  it('a limiter that cannot answer refuses (closed): nothing is made', async () => {
    h.refuseAll = true;
    const { challenge } = signInviteSignupChallenge(INVITE_CODE_TEST_SIGNER, {
      inviteId: INVITE_ID,
      email: ADDRESS,
      code: '123456',
      now: new Date(),
    })!;
    const res = await acceptInviteWithSignupAction({
      token: INVITE_REF,
      password: CHOSEN_VALUE,
      code: '123456',
      challenge,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expectNoAccount();
  });

  it('a missing code is refused before anything is counted', async () => {
    h.limiterCalls = [];
    await acceptInviteWithSignupAction({ token: INVITE_REF, password: CHOSEN_VALUE });
    expect(h.limiterCalls).toEqual([]);
  });
});

describe('sendInviteSignupCodeAction', () => {
  it('emails the code to the invite address and answers only the challenge and its expiry', async () => {
    invite(INVITE_ID, INVITE_REF, 'New.Member@Example.test');
    const res = await sendInviteSignupCodeAction({ token: INVITE_REF });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Object.keys(res.data).sort()).toEqual(['challenge', 'expiresAt']);
    expect(res.data.challenge.startsWith(`v1.${INVITE_ID}.`)).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = sendEmail.mock.calls[0]![0];
    expect(mail.to).toBe(ADDRESS);
    expect(mail.subject).toBe('Your StockPilot sign-up code');
    expect(mail.text).toContain('Example Workspace');
    expect(mail.html).toContain('Example Workspace');
    expect(mail.text).toContain('10 minutes');
    expect(mail.text).toContain(
      'If you did not ask to join, ignore this email. No account is made without this code.',
    );
    const code = sentCode();
    expect(JSON.stringify(res)).not.toContain(code);
    expect(mail.subject).not.toContain(code);
  });

  it('counts five an hour per invite and ten a day per invited address, closed, before the email', async () => {
    invite(INVITE_ID, INVITE_REF, ADDRESS);
    await sendInviteSignupCodeAction({ token: INVITE_REF });
    expect(h.limiterCalls).toHaveLength(2);
    expect(h.limiterCalls[0]).toMatchObject({
      key: SEND_BY_INVITE,
      limit: 5,
      windowMs: 60 * 60_000,
      mode: 'closed',
    });
    expect(h.limiterCalls[1]).toMatchObject({
      limit: 10,
      windowMs: 24 * 60 * 60_000,
      mode: 'closed',
    });
    expect(h.limiterCalls[1]!.key).toMatch(/^invite-signup-send:address:[0-9a-f]{64}$/);
    expect(h.order.indexOf('email')).toBeGreaterThan(h.order.indexOf(`limit:${h.limiterCalls[1]!.key}`));
  });

  it.each([
    ['the invite hour', SEND_BY_INVITE],
    ['the address day', null],
  ])('over %s: the limit sentence, and no email', async (_label, key) => {
    invite(INVITE_ID, INVITE_REF, ADDRESS);
    if (key) h.refused.add(key);
    else {
      await sendInviteSignupCodeAction({ token: INVITE_REF });
      h.refused.add(h.limiterCalls[1]!.key);
      sendEmail.mockClear();
    }
    const res = await sendInviteSignupCodeAction({ token: INVITE_REF });
    expect(res).toEqual({ ok: false, error: { code: 'rate_limited', message: LIMIT } });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a limiter that cannot answer refuses (closed): no email', async () => {
    invite(INVITE_ID, INVITE_REF, ADDRESS);
    h.refuseAll = true;
    const res = await sendInviteSignupCodeAction({ token: INVITE_REF });
    expect(res).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  describe('sends nothing, and counts nothing, for each refused invite state, with the answer the sign-up gives', () => {
    const states: Array<[string, () => void]> = [
      ['no such invite', () => {}],
      ['already accepted', () => invite(INVITE_ID, INVITE_REF, ADDRESS, { accepted_at: '2026-01-01T00:00:00Z' })],
      [
        'past its expiry',
        () => invite(INVITE_ID, INVITE_REF, ADDRESS, { expires_at: '2020-01-01T00:00:00Z' }),
      ],
      [
        'withdrawn',
        () => invite(INVITE_ID, INVITE_REF, ADDRESS, { revoked_at: '2026-01-01T00:00:00Z' }),
      ],
      [
        'an address that already has an account',
        () => {
          h.accounts.add(ADDRESS);
          invite(INVITE_ID, INVITE_REF, ADDRESS);
        },
      ],
      ['a platform-admin address', () => invite(INVITE_ID, INVITE_REF, ADMIN_EMAIL)],
    ];

    it.each(states)('%s', async (_label, arrange) => {
      arrange();
      const signUp = await acceptInviteWithSignupAction({ token: INVITE_REF, password: CHOSEN_VALUE });
      const res = await sendInviteSignupCodeAction({ token: INVITE_REF });
      expect(res.ok).toBe(false);
      expect(res).toEqual(signUp);
      expect(sendEmail).not.toHaveBeenCalled();
      expect(h.limiterCalls).toEqual([]);
    });

    it('an allowlisted address answers the existing-account answer word for word', async () => {
      h.accounts.add(ADDRESS);
      invite(INVITE_ID, INVITE_REF, ADDRESS);
      const existing = await sendInviteSignupCodeAction({ token: INVITE_REF });
      h.invites = [];
      invite(INVITE_B_ID, INVITE_REF_B, ADMIN_EMAIL);
      const allowlisted = await sendInviteSignupCodeAction({ token: INVITE_REF_B });
      expect(allowlisted).toEqual(existing);
      expect(sendEmail).not.toHaveBeenCalled();
    });
  });

  it('a token that is empty is a validation error, and nothing is sent', async () => {
    const res = await sendInviteSignupCodeAction({ token: '' });
    expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('an email the service refused, and one with no email key: a plain sentence, no code, reported without it', async () => {
    invite(INVITE_ID, INVITE_REF, ADDRESS);
    for (const mail of [
      { ok: false, id: undefined },
      { ok: true, id: 'dryrun' },
    ]) {
      h.mail = mail;
      const res = await sendInviteSignupCodeAction({ token: INVITE_REF });
      expect(res).toEqual({
        ok: false,
        error: {
          code: 'internal_error',
          message: 'We could not send the code. Try again in a few minutes.',
        },
      });
    }
    expect(reportError).toHaveBeenCalledTimes(2);
  });
});

describe('the code is in the email and nowhere else', () => {
  it('is in no error report, no log line and no answer, through every path', async () => {
    invite(INVITE_ID, INVITE_REF, ADDRESS);
    const answers: unknown[] = [];

    const sent = await sendInviteSignupCodeAction({ token: INVITE_REF });
    answers.push(sent);
    const code = sentCode();
    if (!sent.ok) throw new Error('not sent');
    // A wrong try, a right try, a limited try and a failed email.
    answers.push(
      await acceptInviteWithSignupAction({
        token: INVITE_REF,
        password: CHOSEN_VALUE,
        code: code === '000000' ? '000001' : '000000',
        challenge: sent.data.challenge,
      }),
    );
    h.mail = { ok: false, id: undefined };
    answers.push(await sendInviteSignupCodeAction({ token: INVITE_REF }));
    h.mail = { ok: true, id: 'mail-1' };
    h.refuseAll = true;
    answers.push(
      await acceptInviteWithSignupAction({
        token: INVITE_REF,
        password: CHOSEN_VALUE,
        code,
        challenge: sent.data.challenge,
      }),
    );
    h.refuseAll = false;
    answers.push(
      await acceptInviteWithSignupAction({
        token: INVITE_REF,
        password: CHOSEN_VALUE,
        code,
        challenge: sent.data.challenge,
      }),
    );

    // The challenge is an answer by design (a signature, not the code); take it
    // out so a run of digits inside its random tag cannot match by chance.
    const seen = JSON.stringify([
      vi.mocked(reportError).mock.calls,
      logs,
      answers,
      stub.rpcCalls,
      h.limiterCalls,
      vi.mocked(acceptInviteWithToken).mock.calls,
      createUser.mock.calls.map((c) => ({ ...c[0], password: undefined })),
    ]).split(sent.data.challenge).join('CHALLENGE');
    expect(seen).not.toContain(code);
  });
});
