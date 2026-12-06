import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The app's own record of the email changes it starts (docket S121, plan
 * AUTH-1116 row W1, table public.email_change_requests from migration 0511).
 *
 * What these tests prove:
 *   * a request writes the record before any link is minted: a SHA-256 digest
 *     of the address (trimmed, lower-cased), never the address itself, the
 *     surface and the time; a record that cannot be written stops the
 *     request before anything is minted or sent;
 *   * a request or a Resend whose mint fails puts the record back as it was
 *     (the earlier record, or no row), unless the Auth server now matches the
 *     new record (its address AND its request time), so the person's own
 *     change is never disowned by a failed mint, asking again for the address
 *     already pending included; and two requests racing (or a request racing
 *     a Resend) end with a record that names what the Auth server holds;
 *   * a session that has not stepped up is asked to before a request or a
 *     Resend spends any limiter, reads or writes the record, or writes an
 *     audit row;
 *   * status says `startedHere` only when the record names the pending
 *     address (any case) AND the Auth server's request time is empty or falls
 *     within a minute after the record's time (so a later direct change to
 *     the same address, or a stale record, is not the app's); another
 *     address, or no record at all, is a change the app did not start: there
 *     is no exception for changes from before the record existed;
 *   * the first time status, resend or cancel meets such a change, one
 *     `user.email.change_not_started_here` audit row is written; its once-only
 *     gate is keyed on the account, the Auth server's request time and the
 *     address digest, held for 24 days (under the limiter's 32-bit window),
 *     and given back when the row could not be written;
 *   * Resend refuses such a change with `conflict` and its sentence, and
 *     mints and sends nothing;
 *   * cancel and completion remove the record; cancel works for either kind;
 *   * a record that cannot be read: status still shows the pending change
 *     (startedHere false, reported, no audit row) so it can be cancelled;
 *     request and resend answer an internal error and nothing is sent.
 */

const generateLink = vi.fn();
const getUserById = vi.fn();
const rpc = vi.fn();
const checkRateLimit = vi.fn();
const releaseRateLimitClaim = vi.fn();
const verifyPasswordSideChannel = vi.fn();
const sendEmail = vi.fn();

interface Row {
  new_email_hash: string;
  source: string;
  requested_at: string;
}
const records: Record<string, Row | undefined> = {};
const fault = { read: false, write: false, remove: false, audit: false };
const calls: { op: string; table: string; payload?: unknown; at: number }[] = [];
let tick = 0;
const profile = {
  email: 'old@example.com',
  full_name: 'Dana Keeler',
  disabled_at: null,
  deleted_at: null,
};

/** The Auth server's state for the one account: what it holds as pending, and when it stamped it. */
const auth: { email: string; pending: string | null; sentAt: string | null } = {
  email: 'old@example.com',
  pending: null,
  sentAt: null,
};
/** Which of the two link mints the Auth server refuses. */
const mintFault = { current: false, next: false };
/** Called before a mint for this address goes on (the race test holds one here). */
const beforeMint: Record<string, (() => Promise<void>) | undefined> = {};

function fromStub(table: string) {
  if (table === 'email_change_requests') {
    return {
      select: (cols: string) => ({
        eq: (_col: string, userId: string) => ({
          maybeSingle: async () => {
            calls.push({ op: 'select', table, payload: cols, at: ++tick });
            if (fault.read) return { data: null, error: { message: 'boom' } };
            return { data: records[userId] ?? null, error: null };
          },
        }),
      }),
      upsert: async (payload: Row & { user_id: string }) => {
        calls.push({ op: 'upsert', table, payload, at: ++tick });
        if (fault.write) return { error: { message: 'boom' } };
        records[payload.user_id] = {
          new_email_hash: payload.new_email_hash,
          source: payload.source,
          requested_at: payload.requested_at,
        };
        return { error: null };
      },
      delete: () => ({
        eq: async (_col: string, userId: string) => {
          calls.push({ op: 'delete', table, payload: userId, at: ++tick });
          if (fault.remove) return { error: { message: 'boom' } };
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
      if (table === 'audit_logs' && fault.audit)
        return { error: { message: 'boom', code: '42501' } };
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
  releaseRateLimitClaim: (...args: unknown[]) => releaseRateLimitClaim(...args),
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

import * as service from './email-change';
import {
  cancelEmailChange,
  completeEmailChange,
  emailChangeAddressHash,
  getEmailChangeStatus,
  requestEmailChange,
  RESEND_NOT_STARTED_HERE_MESSAGE,
  resendEmailChange,
} from './email-change';

const USER_ID = '55555555-5555-4555-8555-555555555555';
const OLD = 'old@example.com';
const NEW = 'new@example.com';
const OTHER = 'someone-else@example.net';
const THIRD = 'third@example.org';
const MFA = { enrolled: false, aal2: false, setUpOwed: false };
const AAL1 = { enrolled: true, aal2: false, setUpOwed: false };
const digest = (a: string) => createHash('sha256').update(a.trim().toLowerCase()).digest('hex');
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const GATE_MS = 24 * 24 * 3600_000;

/** The Auth server holds `pending` (or nothing), stamped at `sentAt`. */
function holds(pending: string | null, sentAt: string | null = minutesAgo(5)) {
  auth.pending = pending;
  auth.sentAt = pending ? sentAt : null;
}
/** The app's record of a change to `address`, written at `requestedAt`. */
function recordFor(address: string, requestedAt: string, source = 'web'): Row {
  return { new_email_hash: digest(address), source, requested_at: requestedAt };
}
/** The account holds an app-started change to `address`: record and Auth server agree. */
function ownChange(address: string) {
  const at = minutesAgo(5);
  holds(address, at);
  records[USER_ID] = recordFor(address, at);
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
const limiterKeys = () => checkRateLimit.mock.calls.map((c) => String(c[0]));
const ask = (newEmail: string, extra: Partial<Parameters<typeof requestEmailChange>[0]> = {}) =>
  requestEmailChange({
    userId: USER_ID,
    newEmail,
    currentPassword: 'test-only-current-password',
    mfa: MFA,
    source: 'web',
    ...extra,
  });

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(records)) delete records[k];
  for (const k of Object.keys(beforeMint)) delete beforeMint[k];
  Object.assign(fault, { read: false, write: false, remove: false, audit: false });
  Object.assign(mintFault, { current: false, next: false });
  Object.assign(auth, { email: OLD, pending: null, sentAt: null });
  calls.length = 0;
  tick = 0;
  getUserById.mockImplementation(async () => ({
    data: {
      user: {
        id: USER_ID,
        email: auth.email,
        ...(auth.pending ? { new_email: auth.pending, email_change_sent_at: auth.sentAt } : {}),
      },
    },
    error: null,
  }));
  checkRateLimit.mockResolvedValue({ allowed: true });
  releaseRateLimitClaim.mockResolvedValue(true);
  verifyPasswordSideChannel.mockResolvedValue({ ok: true });
  sendEmail.mockResolvedValue({ ok: true, id: 'msg' });
  rpc.mockImplementation(async (name: string) => {
    if (name === 'auth_user_exists_by_email') return { data: false, error: null };
    if (name === 'cancel_pending_email_change') {
      auth.pending = null;
      auth.sentAt = null;
      return { data: true, error: null };
    }
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  });
  // The Auth server: each mint of a change names its address and stamps the time.
  generateLink.mockImplementation(async (params: { type: string; newEmail: string }) => {
    await beforeMint[params.newEmail]?.();
    calls.push({ op: 'generateLink', table: params.type, payload: params.newEmail, at: ++tick });
    const refused =
      (params.type === 'email_change_current' && mintFault.current) ||
      (params.type === 'email_change_new' && mintFault.next);
    if (refused) return { data: null, error: { message: 'Auth server refused the link' } };
    auth.pending = params.newEmail;
    auth.sentAt = new Date().toISOString();
    return {
      data: { properties: { hashed_token: 'cd'.repeat(28), email_otp: '12345678' } },
      error: null,
    };
  });
});

describe("a request writes the app's own record before anything is minted", () => {
  it('records a digest of the address (trimmed, lower-cased), the surface and the time, then mints and sends', async () => {
    await ask('  New@Example.com ', { source: 'mobile' });
    const upsert = calls.find((c) => c.op === 'upsert');
    const payload = upsert?.payload as Record<string, unknown>;
    expect(payload).toMatchObject({
      user_id: USER_ID,
      new_email_hash: digest(NEW),
      source: 'mobile',
    });
    expect(Number.isFinite(Date.parse(String(payload.requested_at)))).toBe(true);
    // The address itself is never stored.
    expect(JSON.stringify(payload)).not.toMatch(/example\.com/i);
    const firstMint = calls.find((c) => c.op === 'generateLink');
    expect(upsert!.at).toBeLessThan(firstMint!.at);
    expect(records[USER_ID]?.new_email_hash).toBe(digest(NEW));
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it('the digest is the plain SHA-256 of the trimmed, lower-cased address', () => {
    expect(emailChangeAddressHash('  New@Example.COM ')).toBe(digest(NEW));
    expect(emailChangeAddressHash(NEW)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a record that cannot be written stops the request: nothing minted or sent, no "sent" row, one report', async () => {
    fault.write = true;
    // An internal error's public words are the generic ones (ServiceError).
    await expect(ask(NEW)).rejects.toMatchObject({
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

  it('a record that cannot be read stops the request before anything is written, minted or sent', async () => {
    fault.read = true;
    await expect(ask(NEW)).rejects.toMatchObject({ code: 'internal_error' });
    expect(calls.filter((c) => c.op === 'upsert')).toEqual([]);
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a refused request (wrong password) writes no record', async () => {
    verifyPasswordSideChannel.mockResolvedValue({ ok: false, reason: 'invalid_password' });
    await expect(ask(NEW)).rejects.toMatchObject({ code: 'forbidden' });
    expect(calls.filter((c) => c.op === 'upsert')).toEqual([]);
  });

  it('a session that has not stepped up, asking three times, spends no limiter and touches no record', async () => {
    for (let i = 0; i < 3; i++) {
      await expect(ask(NEW, { mfa: AAL1 })).rejects.toMatchObject({
        code: 'forbidden',
        details: { reason: 'aal2_required' },
      });
    }
    expect(limiterKeys().filter((k) => k.startsWith('emailchange:'))).toEqual([]);
    expect(limiterKeys().filter((k) => k.startsWith('emailchange-target:'))).toEqual([]);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(verifyPasswordSideChannel).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.table === 'email_change_requests')).toEqual([]);
    expect(generateLink).not.toHaveBeenCalled();
  });
});

describe('a request whose mint fails puts the record back', () => {
  it("the person's own earlier change stays theirs: the earlier record comes back exactly, no false audit row", async () => {
    ownChange(NEW);
    const before = { ...records[USER_ID]! };
    mintFault.current = true;
    await expect(ask(THIRD)).rejects.toMatchObject({ code: 'internal_error' });
    expect(auth.pending).toBe(NEW);
    expect(records[USER_ID]).toEqual(before);
    expect(sendEmail).not.toHaveBeenCalled();

    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: NEW, startedHere: true });
    expect(notStartedRows()).toEqual([]);
  });

  it('with no earlier record, the row is removed again', async () => {
    mintFault.current = true;
    await expect(ask(NEW)).rejects.toMatchObject({ code: 'internal_error' });
    expect(records[USER_ID]).toBeUndefined();
    expect(calls.filter((c) => c.op === 'delete')).toHaveLength(1);
  });

  it('when the Auth server already holds the new address (the second mint failed), the new record stays', async () => {
    ownChange(OTHER);
    mintFault.next = true;
    await expect(ask(NEW)).rejects.toMatchObject({ code: 'internal_error' });
    expect(auth.pending).toBe(NEW);
    expect(records[USER_ID]?.new_email_hash).toBe(digest(NEW));
  });

  it('a put-back that itself fails is reported, and the mint error is the answer', async () => {
    ownChange(NEW);
    mintFault.current = true;
    const original = getUserById.getMockImplementation()!;
    let reads = 0;
    getUserById.mockImplementation(async (...a: unknown[]) => {
      reads += 1;
      // The request's own read, then the put-back's read fails.
      if (reads >= 2) return { data: { user: null }, error: { message: 'down' } };
      return original(...a);
    });
    await expect(ask(THIRD)).rejects.toMatchObject({ code: 'internal_error' });
    expect(vi.mocked(reporter.reportError)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: 'email_change.record_restore_failed' }),
    );
  });
});

describe("a failed mint never disowns the person's own change (address and request time)", () => {
  /** An own change to `address` asked for `mins` minutes ago: record and Auth server agree. */
  function ownChangeAgo(address: string, mins: number) {
    const at = minutesAgo(mins);
    holds(address, at);
    records[USER_ID] = recordFor(address, at);
  }

  it('a Resend whose first mint fails puts the earlier record back: still started here, no row, Resend works again', async () => {
    ownChangeAgo(NEW, 20);
    const before = { ...records[USER_ID]! };
    mintFault.current = true;
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(records[USER_ID]).toEqual(before);
    expect(sendEmail).not.toHaveBeenCalled();

    expect(await getEmailChangeStatus(USER_ID, 'web')).toMatchObject({
      pendingEmail: NEW,
      startedHere: true,
    });
    expect(notStartedRows()).toEqual([]);

    mintFault.current = false;
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).resolves.toMatchObject({
      pendingEmail: NEW,
    });
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(true);
  });

  it('a Resend whose second mint fails (the Auth server stamped the new time) keeps the new record', async () => {
    ownChangeAgo(NEW, 20);
    mintFault.next = true;
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(true);
    expect(notStartedRows()).toEqual([]);
  });

  it('asking again for the address already pending, first mint failing: the earlier record comes back', async () => {
    ownChangeAgo(NEW, 20);
    const before = { ...records[USER_ID]! };
    mintFault.current = true;
    await expect(ask(NEW)).rejects.toMatchObject({ code: 'internal_error' });
    expect(records[USER_ID]).toEqual(before);
    expect(await getEmailChangeStatus(USER_ID, 'web')).toMatchObject({
      pendingEmail: NEW,
      startedHere: true,
    });
    expect(notStartedRows()).toEqual([]);
  });

  it('a request racing a Resend: the Resend that mints last ends with its own record', async () => {
    // The Resend (for NEW) writes its record, then waits at its mint; a
    // request for OTHER runs to the end; then the Resend mints NEW.
    ownChangeAgo(NEW, 20);
    let releaseR!: () => void;
    let reachedR!: () => void;
    const rWaiting = new Promise<void>((r) => {
      reachedR = r;
    });
    const rGo = new Promise<void>((r) => {
      releaseR = r;
    });
    let held = false;
    beforeMint[NEW] = async () => {
      if (held) return;
      held = true;
      reachedR();
      await rGo;
    };
    const r = resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' });
    await rWaiting;
    await ask(OTHER);
    releaseR();
    await r;
    expect(auth.pending).toBe(NEW);
    expect(await getEmailChangeStatus(USER_ID, 'web')).toMatchObject({
      pendingEmail: NEW,
      startedHere: true,
    });
    expect(notStartedRows()).toEqual([]);
  });
});

describe('two requests of the same person racing', () => {
  it('end with a record that names the address the Auth server holds', async () => {
    // A writes its record for NEW, then waits at its mint; B (OTHER) runs to
    // the end; then A mints. The Auth server ends holding NEW.
    let releaseA!: () => void;
    let reachedA!: () => void;
    const aWaiting = new Promise<void>((r) => {
      reachedA = r;
    });
    const aGo = new Promise<void>((r) => {
      releaseA = r;
    });
    let held = false;
    beforeMint[NEW] = async () => {
      if (held) return;
      held = true;
      reachedA();
      await aGo;
    };
    const a = ask(NEW);
    await aWaiting;
    await ask(OTHER);
    expect(auth.pending).toBe(OTHER);
    releaseA();
    await a;

    expect(auth.pending).toBe(NEW);
    expect(records[USER_ID]?.new_email_hash).toBe(digest(NEW));
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: NEW, startedHere: true });
    expect(notStartedRows()).toEqual([]);
  });

  it('the other order: the later mint wins, and so does its record', async () => {
    let releaseA!: () => void;
    let reachedA!: () => void;
    const aWaiting = new Promise<void>((r) => {
      reachedA = r;
    });
    const aGo = new Promise<void>((r) => {
      releaseA = r;
    });
    // A is held AFTER its mint (at its first mail), so B's mint is the later one.
    let held = false;
    sendEmail.mockImplementation(async () => {
      if (!held) {
        held = true;
        reachedA();
        await aGo;
      }
      return { ok: true, id: 'msg' };
    });
    const a = ask(NEW);
    await aWaiting;
    await ask(OTHER);
    releaseA();
    await a;
    expect(auth.pending).toBe(OTHER);
    expect(records[USER_ID]?.new_email_hash).toBe(digest(OTHER));
  });
});

describe('status: startedHere', () => {
  it('true when the record names the pending address, in any case, and the times agree; no audit row', async () => {
    ownChange(NEW);
    auth.pending = 'New@Example.com';
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: 'New@Example.com', startedHere: true });
    expect(notStartedRows()).toEqual([]);
  });

  it('false when the record names another address, with one audit row naming both addresses and the request time', async () => {
    const sentAt = minutesAgo(5);
    holds(OTHER, sentAt);
    records[USER_ID] = recordFor(NEW, sentAt);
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

  it.each([
    ['five minutes ago', 5],
    ['a day ago', 24 * 60],
    ['a month ago', 30 * 24 * 60],
  ])(
    'false when there is no record, whenever the change was asked for (%s): no exception for older changes',
    async (_l, mins) => {
      holds(NEW, minutesAgo(mins));
      expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
      expect(notStartedRows()).toHaveLength(1);
    },
  );

  it('there is no pre-record cut-off any more', () => {
    expect('EMAIL_CHANGE_RECORDS_SINCE' in service).toBe(false);
  });

  it('false when the record names the same address but the Auth server stamped it more than a minute later (a later change to the same address)', async () => {
    holds(NEW, minutesAgo(5));
    records[USER_ID] = recordFor(NEW, minutesAgo(30));
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
    expect(notStartedRows()).toHaveLength(1);
  });

  it('false when the Auth server stamped the change well before the record (a stale record)', async () => {
    holds(NEW, minutesAgo(30));
    records[USER_ID] = recordFor(NEW, minutesAgo(5));
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
  });

  it('true within the minute after the record, and a few seconds before it (clocks of two machines)', async () => {
    const t = Date.now() - 5 * 60_000;
    holds(NEW, new Date(t + 50_000).toISOString());
    records[USER_ID] = recordFor(NEW, new Date(t).toISOString());
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(true);
    holds(NEW, new Date(t - 3_000).toISOString());
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(true);
  });

  // S121 N2 round 1 (S1): the Auth server empties the request time only on a
  // password change, and every change the app mints has one (the request
  // fails before sending when it does not, assertRequestTimeRecorded). So a
  // pending change with no request time outlived a password change: it is
  // never the app's to re-send, whatever its record says. Cancel stays.
  it('false when the Auth server holds no request time (only a password change empties it), even with a record naming the address', async () => {
    holds(NEW, null);
    records[USER_ID] = recordFor(NEW, minutesAgo(90));
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(false);
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('nothing pending: startedHere is false, and the record is not read', async () => {
    holds(null);
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: null, startedHere: false });
    expect(calls.filter((c) => c.table === 'email_change_requests')).toEqual([]);
    expect(notStartedRows()).toEqual([]);
  });

  it('a record that cannot be read: the pending change is still shown (startedHere false), reported, no audit row', async () => {
    ownChange(NEW);
    fault.read = true;
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: NEW, startedHere: false });
    expect(notStartedRows()).toEqual([]);
    expect(vi.mocked(reporter.reportError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'email_change.record_read_failed' }),
    );
  });
});

describe('the one audit row for a change the app did not start', () => {
  it('its gate is keyed on the account, the request time and the address digest; held 24 days, closed', async () => {
    const sentAt = minutesAgo(5);
    holds(OTHER, sentAt);
    await getEmailChangeStatus(USER_ID, 'web');
    const gate = checkRateLimit.mock.calls.find((c) =>
      String(c[0]).startsWith('emailchange-notstarted:'),
    );
    expect(gate![0]).toBe(
      `emailchange-notstarted:${USER_ID}:${sentAt}:${digest(OTHER).slice(0, 32)}`,
    );
    expect(gate!.slice(1)).toEqual([1, GATE_MS, 'closed']);
    // The limiter's window is a 32-bit count of milliseconds.
    expect(GATE_MS).toBeLessThanOrEqual(2_147_483_647);

    // The gate is held: a second look writes nothing.
    checkRateLimit.mockResolvedValue({ allowed: false });
    await getEmailChangeStatus(USER_ID, 'web');
    expect(notStartedRows()).toHaveLength(1);
    expect(releaseRateLimitClaim).not.toHaveBeenCalled();
  });

  it('a change with no request time is keyed by "none", never by an empty time', async () => {
    holds(OTHER, null);
    await getEmailChangeStatus(USER_ID, 'web');
    const gate = checkRateLimit.mock.calls.find((c) =>
      String(c[0]).startsWith('emailchange-notstarted:'),
    );
    expect(gate![0]).toContain(':none:');
  });

  it('a row that could not be written gives the claim back, so the next look tries again', async () => {
    const sentAt = minutesAgo(5);
    holds(OTHER, sentAt);
    fault.audit = true;
    await getEmailChangeStatus(USER_ID, 'web');
    expect(releaseRateLimitClaim).toHaveBeenCalledWith(
      `emailchange-notstarted:${USER_ID}:${sentAt}:${digest(OTHER).slice(0, 32)}`,
    );
  });

  it('a limiter that cannot count writes no row and gives nothing back', async () => {
    holds(OTHER);
    checkRateLimit.mockResolvedValue({ allowed: false, failed: true });
    await getEmailChangeStatus(USER_ID, 'web');
    expect(notStartedRows()).toEqual([]);
    expect(releaseRateLimitClaim).not.toHaveBeenCalled();
  });
});

describe('Resend refuses a change the app did not start', () => {
  it.each([
    ['no record', undefined],
    ['a record for another address', 'other'],
  ])(
    '%s: conflict with its sentence; nothing minted or sent; one audit row',
    async (_label, kind) => {
      holds(OTHER);
      if (kind) records[USER_ID] = recordFor(NEW, auth.sentAt!);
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
    ).rejects.toMatchObject({
      code: 'conflict',
    });
    checkRateLimit.mockImplementation(async (key: string) => ({
      allowed: !key.startsWith('emailchange-notstarted:'),
    }));
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(notStartedRows()).toHaveLength(1);
  });

  it('the sentence names no address and says what to do', () => {
    expect(RESEND_NOT_STARTED_HERE_MESSAGE).toBe(
      'This email change was not started in StockPilot, so it cannot be sent again. Cancel it, or start a new change.',
    );
  });

  it('a change the app started is re-sent; its record is refreshed for the same address, and stays its own', async () => {
    ownChange(NEW);
    const before = records[USER_ID]!.requested_at;
    const r = await resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'mobile' });
    expect(r.pendingEmail).toBe(NEW);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(records[USER_ID]).toMatchObject({ new_email_hash: digest(NEW), source: 'mobile' });
    expect(Date.parse(records[USER_ID]!.requested_at)).toBeGreaterThan(Date.parse(before));
    expect(auditEvents()).toEqual(['user.email.change_resent']);
    expect((await getEmailChangeStatus(USER_ID, 'web')).startedHere).toBe(true);
  });

  it.each([
    ['a change the app did not start', OTHER],
    ['nothing pending', null],
  ])(
    'a session that has not stepped up is asked to first (%s): no record read, no limiter, no audit row',
    async (_label, pending) => {
      holds(pending);
      await expect(
        resendEmailChange({ userId: USER_ID, mfa: AAL1, source: 'web' }),
      ).rejects.toMatchObject({
        code: 'forbidden',
        details: { reason: 'aal2_required' },
      });
      expect(calls.filter((c) => c.table === 'email_change_requests')).toEqual([]);
      expect(checkRateLimit).not.toHaveBeenCalled();
      expect(auditEvents()).toEqual([]);
      expect(generateLink).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
    },
  );

  it('a record that cannot be read: an internal error, nothing minted or sent', async () => {
    ownChange(NEW);
    fault.read = true;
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
    ownChange(NEW);
    await expect(cancelEmailChange({ userId: USER_ID, source: 'web' })).resolves.toEqual({
      cancelled: true,
    });
    expect(records[USER_ID]).toBeUndefined();
    expect(notStartedRows()).toEqual([]);
  });

  it('cancel of a change the app did not start still cancels it, and writes the one audit row', async () => {
    holds(OTHER);
    records[USER_ID] = recordFor(NEW, auth.sentAt!);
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
    fault.read = true;
    fault.remove = true;
    await expect(cancelEmailChange({ userId: USER_ID, source: 'web' })).resolves.toEqual({
      cancelled: true,
    });
    expect(vi.mocked(reporter.reportError)).toHaveBeenCalled();
  });

  it('completion removes the record', async () => {
    auth.email = NEW;
    records[USER_ID] = recordFor(NEW, minutesAgo(5));
    await completeEmailChange({ userId: USER_ID });
    expect(records[USER_ID]).toBeUndefined();
  });
});

/**
 * Docket S121 follow-up N2: a password change cancels a pending email change
 * and removes the app's record of it. The Auth server clears only the
 * change's request time and tokens on a password change, so without this the
 * Settings card offered "Expired, Resend" for an address chosen by whoever
 * knew the OLD password. Every server path that sets a password calls
 * cancelEmailChangeAfterPasswordSet AFTER the password is set (the guard in
 * src/test/email-change-own-record.guard.test.ts holds that); here: what it
 * does, and that it never throws.
 */
describe('a password change cancels a pending email change (S121 N2)', () => {
  const cancelledRows = () =>
    calls
      .filter((c) => c.op === 'insert' && c.table === 'audit_logs')
      .map((c) => c.payload as { event: string; metadata: Record<string, unknown> })
      .filter((p) => p.event === 'user.email.change_cancelled');
  const failureReports = () =>
    vi
      .mocked(reporter.reportError)
      .mock.calls.filter(
        (c) => (c[1] as { tag?: string }).tag === 'email_change.cancel_after_password_failed',
      );

  it("the app's own change (request time cleared by the password change): cancelled, record removed, one cancel row naming the reason", async () => {
    ownChange(NEW);
    auth.sentAt = null;
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_changed' }),
    ).resolves.toBe('cancelled');
    expect(rpc).toHaveBeenCalledWith('cancel_pending_email_change', { p_user_id: USER_ID });
    expect(auth.pending).toBeNull();
    expect(records[USER_ID]).toBeUndefined();
    expect(auditEvents()).toEqual(['user.email.change_cancelled']);
    expect(cancelledRows()[0]!.metadata).toMatchObject({
      from: OLD,
      to: NEW,
      source: 'web',
      reason: 'password_changed',
    });
    expect(failureReports()).toEqual([]);
  });

  it('a change the app did not start is cancelled too, with its one not-started row', async () => {
    holds(OTHER, null);
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_reset' }),
    ).resolves.toBe('cancelled');
    expect(auth.pending).toBeNull();
    expect(auditEvents()).toEqual([
      'user.email.change_not_started_here',
      'user.email.change_cancelled',
    ]);
    expect(cancelledRows()[0]!.metadata).toMatchObject({ reason: 'password_reset' });
  });

  it('nothing pending: nothing is cancelled, removed or written, and nothing is reported', async () => {
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_changed' }),
    ).resolves.toBe('none');
    expect(rpc).not.toHaveBeenCalledWith('cancel_pending_email_change', expect.anything());
    expect(calls.filter((c) => c.op === 'delete' || c.op === 'insert')).toEqual([]);
    expect(vi.mocked(reporter.reportError)).not.toHaveBeenCalled();
  });

  it('a cancel that fails once is tried once more, and nothing is reported when the second try works', async () => {
    ownChange(NEW);
    auth.sentAt = null;
    let refused = 1;
    const usual = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: unknown) => {
      if (name === 'cancel_pending_email_change' && refused-- > 0)
        return { data: null, error: { message: 'boom' } };
      return usual(name, args);
    });
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_changed' }),
    ).resolves.toBe('cancelled');
    expect(
      rpc.mock.calls.filter((c) => c[0] === 'cancel_pending_email_change'),
    ).toHaveLength(2);
    expect(auth.pending).toBeNull();
    expect(records[USER_ID]).toBeUndefined();
    expect(auditEvents()).toEqual(['user.email.change_cancelled']);
    expect(failureReports()).toEqual([]);
  });

  it('a cancel that fails twice never throws: reported once (no account id, no address), and the record is still removed so Resend refuses the change', async () => {
    ownChange(NEW);
    auth.sentAt = null;
    const usual = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: unknown) => {
      if (name === 'cancel_pending_email_change') return { data: null, error: { message: 'boom' } };
      return usual(name, args);
    });
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_changed' }),
    ).resolves.toBe('failed');
    expect(auth.pending).toBe(NEW);
    expect(records[USER_ID]).toBeUndefined();
    expect(auditEvents()).toEqual([]);
    const reports = failureReports();
    expect(reports).toHaveLength(1);
    expect(reports[0]![1]).toMatchObject({ level: 'error', extra: { reason: 'password_changed' } });
    const said = JSON.stringify(reports[0]);
    expect(said).not.toContain(USER_ID);
    expect(said).not.toContain(NEW);
    expect(said).not.toContain(OLD);
    // The change survives at the Auth server only until a person cancels it:
    // the app no longer calls it its own, so Resend sends nothing.
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(generateLink).not.toHaveBeenCalled();
  });

  it('a not_found other than "nothing pending" is a failure: tried again, reported, and the record removed', async () => {
    ownChange(NEW);
    auth.sentAt = null;
    // The first read (is anything pending?) answers; every later read of the
    // account fails, so Cancel's own load answers not_found ("Account not found.").
    const usual = getUserById.getMockImplementation()!;
    let reads = 0;
    getUserById.mockImplementation(async (id: string) =>
      reads++ === 0 ? usual(id) : { data: { user: null }, error: { message: 'down' } },
    );
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_changed' }),
    ).resolves.toBe('failed');
    expect(failureReports()).toHaveLength(1);
    expect(records[USER_ID]).toBeUndefined();
  });

  for (const [label, field] of [
    ['a disabled account', 'disabled_at'],
    ['a deleted (tombstoned) profile', 'deleted_at'],
  ] as const) {
    it(`${label}: the change is still cancelled (the account-status refusal is for a person's own Cancel, not this one)`, async () => {
      ownChange(NEW);
      auth.sentAt = null;
      (profile as Record<string, unknown>)[field] = '2026-12-01T00:00:00.000Z';
      try {
        await expect(
          service.cancelEmailChangeAfterPasswordSet({
            userId: USER_ID,
            reason: 'password_reset_forced',
          }),
        ).resolves.toBe('cancelled');
        expect(rpc).toHaveBeenCalledWith('cancel_pending_email_change', { p_user_id: USER_ID });
        expect(auth.pending).toBeNull();
        expect(records[USER_ID]).toBeUndefined();
        expect(cancelledRows()[0]!.metadata).toMatchObject({ reason: 'password_reset_forced' });
        expect(failureReports()).toEqual([]);
        // A person's own Cancel on such an account is still refused.
        ownChange(NEW);
        await expect(cancelEmailChange({ userId: USER_ID, source: 'web' })).rejects.toMatchObject({
          code: 'forbidden',
        });
      } finally {
        (profile as Record<string, unknown>)[field] = null;
      }
    });
  }

  it('the cancel fails twice AND the record cannot be removed: Resend still sends nothing (the empty request time decides)', async () => {
    ownChange(NEW);
    auth.sentAt = null;
    fault.remove = true;
    const usual = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: unknown) => {
      if (name === 'cancel_pending_email_change') return { data: null, error: { message: 'boom' } };
      return usual(name, args);
    });
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_reset' }),
    ).resolves.toBe('failed');
    expect(records[USER_ID]).toBeDefined();
    expect(auth.pending).toBe(NEW);
    const s = await getEmailChangeStatus(USER_ID, 'web');
    expect(s).toMatchObject({ pendingEmail: NEW, startedHere: false, expired: true });
    await expect(
      resendEmailChange({ userId: USER_ID, mfa: MFA, source: 'web' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    // Cancel still clears it.
    rpc.mockImplementation(usual);
    await expect(cancelEmailChange({ userId: USER_ID, source: 'web' })).resolves.toEqual({
      cancelled: true,
    });
    expect(auth.pending).toBeNull();
  });

  it('never throws, even when the failure report itself throws', async () => {
    ownChange(NEW);
    getUserById.mockResolvedValue({ data: { user: null }, error: { message: 'down' } });
    vi.mocked(reporter.reportError).mockImplementationOnce(() => {
      throw new Error('reporter down');
    });
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_changed' }),
    ).resolves.toBe('failed');
  });

  it('an account that cannot be read never throws: reported, answered failed', async () => {
    ownChange(NEW);
    getUserById.mockResolvedValue({ data: { user: null }, error: { message: 'down' } });
    await expect(
      service.cancelEmailChangeAfterPasswordSet({ userId: USER_ID, reason: 'password_reset_forced' }),
    ).resolves.toBe('failed');
    expect(failureReports()).toHaveLength(1);
    expect(records[USER_ID]).toBeUndefined();
  });
});
