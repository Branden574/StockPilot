import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The app's own record of the email changes it starts (docket S121, plan
 * AUTH-1116 row W1, table public.email_change_requests from migration 0511).
 *
 * What these tests prove:
 *   * a request writes the record (the address, lower-cased, and the surface)
 *     before any link is minted, and a record that cannot be written stops
 *     the request before anything is minted or sent;
 *   * status says `startedHere` only when the record names the address the
 *     account holds as pending (any case); another address or no record is a
 *     change the app did not start;
 *   * the first time status, resend or cancel meets such a change, one
 *     `user.email.change_not_started_here` audit row is written, once per
 *     change (the gate is closed: a limiter that cannot count writes none);
 *   * Resend refuses such a change with `conflict` and its sentence, and
 *     mints and sends nothing;
 *   * a change the app started before it kept records (its request time set
 *     and older than EMAIL_CHANGE_RECORDS_SINCE, no record at all) is still
 *     the app's only while its links could still be live (the link lifetime
 *     from its request time): no audit row, and a Resend writes its record;
 *     past that lifetime, or with no request time, or with a record for
 *     another address, it never gets that pass;
 *   * EMAIL_CHANGE_RECORDS_SINCE is a real instant and never in the future
 *     (code cannot go live before it is written, so it is never later than
 *     the release);
 *   * cancel and completion remove the record; cancel works for either kind;
 *   * a record that cannot be read: status still shows the pending change
 *     (startedHere false, reported, no audit row) so it can be cancelled;
 *     resend answers an internal error and nothing is sent;
 *   * Resend asks a session that has not stepped up to do so before anything
 *     else: no record read, no limiter row, no audit row.
 */

const generateLink = vi.fn();
const getUserById = vi.fn();
const rpc = vi.fn();
const checkRateLimit = vi.fn();
const verifyPasswordSideChannel = vi.fn();
const sendEmail = vi.fn();

const records: Record<string, { new_email: string; source: string } | undefined> = {};
const recordFault = { read: false, write: false, remove: false };
const calls: { op: string; table: string; payload?: unknown; at: number }[] = [];
let tick = 0;
const profile = {
  email: 'old@example.com',
  full_name: 'Dana Keeler',
  disabled_at: null,
  deleted_at: null,
};

function fromStub(table: string) {
  if (table === 'email_change_requests') {
    return {
      select: () => ({
        eq: (_col: string, userId: string) => ({
          maybeSingle: async () => {
            calls.push({ op: 'select', table, at: ++tick });
            if (recordFault.read) return { data: null, error: { message: 'boom' } };
            return { data: records[userId] ?? null, error: null };
          },
        }),
      }),
      upsert: async (payload: { user_id: string; new_email: string; source: string }) => {
        calls.push({ op: 'upsert', table, payload, at: ++tick });
        if (recordFault.write) return { error: { message: 'boom' } };
        records[payload.user_id] = { new_email: payload.new_email, source: payload.source };
        return { error: null };
      },
      delete: () => ({
        eq: async (_col: string, userId: string) => {
          calls.push({ op: 'delete', table, payload: userId, at: ++tick });
          if (recordFault.remove) return { error: { message: 'boom' } };
          delete records[userId];
          return { error: null };
        },
      }),
    };
  }
  return {
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: table === 'user_profiles' ? profile : null,
          error: null,
        }),
        eq: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }),
      }),
    }),
    update: () => ({ eq: async () => ({ error: null }) }),
    insert: async (payload: unknown) => {
      calls.push({ op: 'insert', table, payload, at: ++tick });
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
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_APP_URL: 'https://app.example.com',
    SUPABASE_SERVICE_ROLE_KEY: 'test-only-signing-input',
  },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/auth-audit', () => ({
  resolveDefaultOrgAndRole: vi.fn(async () => ({ organizationId: 'org-1', role: 'staff' })),
}));

import * as reporter from '@/lib/error-reporter';

import {
  cancelEmailChange,
  completeEmailChange,
  EMAIL_CHANGE_RECORDS_SINCE,
  getEmailChangeStatus,
  requestEmailChange,
  RESEND_NOT_STARTED_HERE_MESSAGE,
  resendEmailChange,
} from './email-change';

const USER_ID = '55555555-5555-4555-8555-555555555555';
const OLD = 'old@example.com';
const NEW = 'new@example.com';
const OTHER = 'someone-else@example.net';
const MFA = { enrolled: false, aal2: false, setUpOwed: false };
const RECENT = () => new Date(Date.now() - 5 * 60_000).toISOString();
const SINCE_MS = new Date(EMAIL_CHANGE_RECORDS_SINCE ?? '2026-12-01T00:00:00Z').getTime();
/** Asked for 10 minutes before records began. */
const BEFORE_RECORDS = new Date(SINCE_MS - 10 * 60_000).toISOString();
/** Asked for a day before records began: its links died long ago. */
const LONG_BEFORE_RECORDS = new Date(SINCE_MS - 24 * 3600_000).toISOString();
/** Only Date is faked: the clock reads `ms`. */
function clockAt(ms: number) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(ms);
}
afterEach(() => {
  vi.useRealTimers();
});
/** Every test runs three hours after records began unless it sets its own clock. */
const DEFAULT_CLOCK = () => clockAt(SINCE_MS + 3 * 3600_000);

function authUser(overrides: Record<string, unknown> = {}) {
  return { data: { user: { id: USER_ID, email: OLD, ...overrides } }, error: null };
}

/** The account holds `pending` (or nothing), with this request time. */
function holds(pending: string | null, sentAt: string | null = RECENT()) {
  getUserById.mockImplementation(async () =>
    generateLink.mock.calls.length >= 2
      ? authUser({ new_email: pending ?? NEW, email_change_sent_at: new Date().toISOString() })
      : authUser(pending ? { new_email: pending, email_change_sent_at: sentAt } : {}),
  );
}

const auditEvents = () =>
  calls
    .filter((c) => c.op === 'insert' && c.table === 'audit_logs')
    .map((c) => (c.payload as { event: string }).event);
const notStartedRows = () =>
  calls
    .filter((c) => c.op === 'insert' && c.table === 'audit_logs')
    .map((c) => c.payload as { event: string; metadata: Record<string, unknown> })
    .filter((p) => p.event === 'user.email.change_not_started_here');

beforeEach(() => {
  vi.clearAllMocks();
  DEFAULT_CLOCK();
  for (const k of Object.keys(records)) delete records[k];
  Object.assign(recordFault, { read: false, write: false, remove: false });
  calls.length = 0;
  tick = 0;
  holds(null);
  checkRateLimit.mockResolvedValue({ allowed: true });
  verifyPasswordSideChannel.mockResolvedValue({ ok: true });
  sendEmail.mockResolvedValue({ ok: true, id: 'msg' });
  rpc.mockImplementation(async (name: string) => {
    if (name === 'auth_user_exists_by_email') return { data: false, error: null };
    if (name === 'cancel_pending_email_change') return { data: true, error: null };
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  });
  generateLink.mockImplementation(async (params: { type: string }) => {
    calls.push({ op: 'generateLink', table: params.type, at: ++tick });
    return {
      data: { properties: { hashed_token: 'cd'.repeat(28), email_otp: '12345678' } },
      error: null,
    };
  });
});

describe("a request writes the app's own record before anything is minted", () => {
  it('records the address (lower-cased) and the surface, then mints and sends', async () => {
    await requestEmailChange({
      userId: USER_ID,
      newEmail: '  New@Example.com ',
      currentPassword: 'test-only-current-password',
      mfa: MFA,
      source: 'mobile',
    });
    const upsert = calls.find((c) => c.op === 'upsert');
    expect(upsert?.payload).toMatchObject({ user_id: USER_ID, new_email: NEW, source: 'mobile' });
    const firstMint = calls.find((c) => c.op === 'generateLink');
    expect(upsert!.at).toBeLessThan(firstMint!.at);
    expect(records[USER_ID]).toEqual({ new_email: NEW, source: 'mobile' });
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it('a record that cannot be written stops the request: nothing minted or sent, no "sent" row, one report', async () => {
    recordFault.write = true;
    await expect(
      requestEmailChange({
        userId: USER_ID,
        newEmail: NEW,
        currentPassword: 'x',
        mfa: MFA,
        source: 'web',
      }),
      // An internal error's public words are the generic ones (ServiceError).
    ).rejects.toMatchObject({
      code: 'internal_error',
      message: 'An internal error occurred. Please try again.',
    });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(auditEvents()).toEqual([]);
    expect(vi.mocked(reporter.reportError)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: 'email_change.record_write_failed' }),
    );
  });

  it('a refused request (wrong password) writes no record', async () => {
    verifyPasswordSideChannel.mockResolvedValue({ ok: false, reason: 'invalid_password' });
    await expect(
      requestEmailChange({
        userId: USER_ID,
        newEmail: NEW,
        currentPassword: 'x',
        mfa: MFA,
        source: 'web',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(calls.filter((c) => c.op === 'upsert')).toEqual([]);
  });
});

describe('status: startedHere', () => {
  it('true when the record names the pending address, in any case; no audit row', async () => {
    holds('New@Example.com');
    records[USER_ID] = { new_email: NEW, source: 'web' };
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: 'New@Example.com', startedHere: true });
    expect(notStartedRows()).toEqual([]);
  });

  it('false when the record names another address, with one audit row naming both addresses and the request time', async () => {
    const sentAt = RECENT();
    holds(OTHER, sentAt);
    records[USER_ID] = { new_email: NEW, source: 'web' };
    const s = await getEmailChangeStatus(USER_ID, 'mobile');
    expect(s).toMatchObject({ pendingEmail: OTHER, startedHere: false });
    expect(notStartedRows()).toHaveLength(1);
    expect(notStartedRows()[0]!.metadata).toMatchObject({
      from: OLD,
      to: OTHER,
      sent_at: sentAt,
      source: 'mobile',
    });
  });

  it('false when there is no record, for a change asked for after records began', async () => {
    holds(OTHER);
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
    expect(notStartedRows()).toHaveLength(1);
  });

  it('the audit row is written once per change: the gate is keyed on the account, the request time and the address', async () => {
    const sentAt = RECENT();
    holds(OTHER, sentAt);
    await getEmailChangeStatus(USER_ID, 'web');
    const gate = checkRateLimit.mock.calls.find((c) =>
      String(c[0]).startsWith('emailchange-notstarted:'),
    );
    expect(gate).toBeDefined();
    expect(gate![0]).toContain(USER_ID);
    expect(gate![0]).toContain(sentAt);
    expect(gate![0]).not.toContain(OTHER);
    expect(gate!.slice(1)).toEqual([1, 24 * 3600_000, 'closed']);

    // The gate has been used: a second look writes nothing.
    checkRateLimit.mockResolvedValue({ allowed: false });
    await getEmailChangeStatus(USER_ID, 'web');
    expect(notStartedRows()).toHaveLength(1);
  });

  it('a change with no request time is keyed by "none", never by an empty time', async () => {
    holds(OTHER, null);
    await getEmailChangeStatus(USER_ID, 'web');
    const gate = checkRateLimit.mock.calls.find((c) =>
      String(c[0]).startsWith('emailchange-notstarted:'),
    );
    expect(gate![0]).toContain(':none:');
  });

  it('nothing pending: startedHere is false, and the record is not read', async () => {
    holds(null);
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: null, startedHere: false });
    expect(calls.filter((c) => c.table === 'email_change_requests')).toEqual([]);
    expect(notStartedRows()).toEqual([]);
  });

  it('a record that cannot be read: the pending change is still shown (startedHere false), reported, no audit row', async () => {
    holds(NEW);
    records[USER_ID] = { new_email: NEW, source: 'web' };
    recordFault.read = true;
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: NEW, startedHere: false });
    expect(notStartedRows()).toEqual([]);
    expect(vi.mocked(reporter.reportError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'email_change.record_read_failed' }),
    );
  });
});

describe('the rule for a change started before the app kept records', () => {
  it('EMAIL_CHANGE_RECORDS_SINCE is a real instant and is not in the future', () => {
    vi.useRealTimers();
    expect(EMAIL_CHANGE_RECORDS_SINCE).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
    expect(Number.isFinite(SINCE_MS)).toBe(true);
    expect(SINCE_MS).toBeLessThanOrEqual(Date.now());
  });

  it("asked for before records began, no record, links still live: the app's, no audit row", async () => {
    clockAt(SINCE_MS + 20 * 60_000);
    holds(NEW, BEFORE_RECORDS);
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(true);
    expect(notStartedRows()).toEqual([]);
  });

  it('a Resend on it while its links are live writes its record, then mints and sends', async () => {
    clockAt(SINCE_MS + 20 * 60_000);
    holds(NEW, BEFORE_RECORDS);
    await resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' });
    expect(records[USER_ID]).toEqual({ new_email: NEW, source: 'web' });
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it('past the link lifetime the pass is gone: not started here, one audit row', async () => {
    clockAt(SINCE_MS + 2 * 3600_000);
    holds(NEW, BEFORE_RECORDS);
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
    expect(notStartedRows()).toHaveLength(1);
  });

  it('asked for long before records began: never the pass, whatever the clock', async () => {
    holds(NEW, LONG_BEFORE_RECORDS);
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
  });

  it('a Resend on one past its link lifetime is refused: nothing written, minted or sent', async () => {
    clockAt(SINCE_MS + 2 * 3600_000);
    holds(NEW, BEFORE_RECORDS);
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({ code: 'conflict', message: RESEND_NOT_STARTED_HERE_MESSAGE });
    expect(calls.filter((c) => c.op === 'upsert')).toEqual([]);
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a change with no request time never gets the pass', async () => {
    holds(NEW, null);
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
  });

  it('a record for another address wins over the pass', async () => {
    clockAt(SINCE_MS + 20 * 60_000);
    holds(OTHER, BEFORE_RECORDS);
    records[USER_ID] = { new_email: NEW, source: 'web' };
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
  });
});

describe('Resend refuses a change the app did not start', () => {
  it.each([
    ['no record', undefined],
    ['a record for another address', { new_email: NEW, source: 'web' }],
  ])(
    '%s: conflict with its sentence; nothing minted or sent; one audit row',
    async (_label, record) => {
      holds(OTHER);
      if (record) records[USER_ID] = record;
      await expect(
        resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'mobile' }),
      ).rejects.toMatchObject({
        code: 'conflict',
        message: RESEND_NOT_STARTED_HERE_MESSAGE,
      });
      expect(generateLink).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
      expect(calls.filter((c) => c.op === 'upsert')).toEqual([]);
      expect(auditEvents()).toEqual(['user.email.change_not_started_here']);
      expect(notStartedRows()[0]!.metadata).toMatchObject({ to: OTHER, source: 'mobile' });
    },
  );

  it('a second refused resend writes no second row', async () => {
    holds(OTHER);
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    checkRateLimit.mockImplementation(async (key: string) => ({
      allowed: !key.startsWith('emailchange-notstarted:'),
    }));
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(notStartedRows()).toHaveLength(1);
  });

  it('the sentence names no address and says what to do', () => {
    expect(RESEND_NOT_STARTED_HERE_MESSAGE).toBe(
      'This email change was not started in StockPilot, so it cannot be sent again. Cancel it, or start a new change.',
    );
  });

  it('a change the app started is re-sent, and its record kept for that address', async () => {
    holds(NEW);
    records[USER_ID] = { new_email: NEW, source: 'mobile' };
    const r = await resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' });
    expect(r.pendingEmail).toBe(NEW);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(records[USER_ID]?.new_email).toBe(NEW);
    expect(auditEvents()).toEqual(['user.email.change_resent']);
  });

  it.each([
    ['a change the app did not start', OTHER],
    ['nothing pending', null],
  ])(
    'a session that has not stepped up is asked to first (%s): no record read, no limiter, no audit row',
    async (_label, pending) => {
      holds(pending);
      await expect(
        resendEmailChange({
          userId: USER_ID,
          mfa: { enrolled: true, aal2: false, setUpOwed: false },
          source: 'web',
        }),
      ).rejects.toMatchObject({ code: 'forbidden', details: { reason: 'aal2_required' } });
      expect(calls.filter((c) => c.table === 'email_change_requests')).toEqual([]);
      expect(checkRateLimit).not.toHaveBeenCalled();
      expect(auditEvents()).toEqual([]);
      expect(generateLink).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
    },
  );

  it('a record that cannot be read: an internal error, nothing minted or sent', async () => {
    holds(NEW);
    records[USER_ID] = { new_email: NEW, source: 'web' };
    recordFault.read = true;
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('cancel and completion remove the record', () => {
  it('cancel of a change the app started removes its record', async () => {
    holds(NEW);
    records[USER_ID] = { new_email: NEW, source: 'web' };
    await expect(cancelEmailChange({ userId: USER_ID, source: 'web' })).resolves.toEqual({
      cancelled: true,
    });
    expect(records[USER_ID]).toBeUndefined();
    expect(notStartedRows()).toEqual([]);
  });

  it('cancel of a change the app did not start still cancels it, and writes the one audit row', async () => {
    holds(OTHER);
    records[USER_ID] = { new_email: NEW, source: 'web' };
    await expect(cancelEmailChange({ userId: USER_ID, source: 'mobile' })).resolves.toEqual({
      cancelled: true,
    });
    expect(rpc).toHaveBeenCalledWith('cancel_pending_email_change', { p_user_id: USER_ID });
    expect(records[USER_ID]).toBeUndefined();
    expect(auditEvents()).toEqual([
      'user.email.change_not_started_here',
      'user.email.change_cancelled',
    ]);
  });

  it('cancel still cancels when the record cannot be read or removed (reported, not refused)', async () => {
    holds(OTHER);
    recordFault.read = true;
    recordFault.remove = true;
    await expect(cancelEmailChange({ userId: USER_ID, source: 'web' })).resolves.toEqual({
      cancelled: true,
    });
    expect(vi.mocked(reporter.reportError)).toHaveBeenCalled();
  });

  it('completion removes the record', async () => {
    getUserById.mockResolvedValue(authUser({ email: NEW }));
    records[USER_ID] = { new_email: NEW, source: 'web' };
    await completeEmailChange({ userId: USER_ID });
    expect(records[USER_ID]).toBeUndefined();
  });
});
