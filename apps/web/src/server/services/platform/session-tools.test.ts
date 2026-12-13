// Re-pinned by feat/private-realtime-channels-web: the sessions message goes through broadcastSessionsRevoked(userId, payload).
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's session tools (S5-R2b, T2a, T2b, T3): the order of the checks
 * before anything changes, each press's writes and its ONE platform audit row,
 * every failure answered as it is, and what never leaves the server (a
 * session's full id, the new password). The gate here is a stub that answers
 * as checkPlatformAdmin({ requireStepUp: true }) does;
 * server/actions/platform/session-tools.real-gate.test.ts runs every press
 * through the REAL gate. Below the gate everything is real (the membership
 * lookup, the sessions list, the end-all helper, the reset sender, the audit
 * recorder) over a recorded service client; the realtime send and the email
 * sender are stubs, so nothing is sent. Made-up people only.
 */

const ORG = '0e000000-0000-4000-8000-000000000001';
const MEMBER = '0e000000-0000-4000-8000-0000000000b1';
const ADMIN = '0e000000-0000-4000-8000-0000000000ad';
const ADMIN_EMAIL = 'console-admin@example.test';
const MEMBER_EMAIL = 'riley@example.test';
const OTHER_ADMIN_EMAIL = 'other-admin@example.test';
const SESSION_A = '5e55a001-0000-4000-8000-00000000aa01';
const SESSION_B = '5e55b002-0000-4000-8000-00000000bb02';
const SIGNED_A = '2026-11-28T17:00:00+00:00';
const SIGNED_B = '2026-11-20T17:00:00+00:00';

type Call =
  | { kind: 'from'; table: string; ops: Array<[string, unknown[]]> }
  | { kind: 'rpc'; fn: string; args: Record<string, unknown> }
  | { kind: 'auth'; method: string; args: unknown[] };

type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => ({
  gate: vi.fn(),
  createAdmin: vi.fn(),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  broadcast: vi.fn(async (_channel: string, _event: string, _payload: unknown) => undefined),
  sendReset: vi.fn(async (_email: string) => true),
  cancelEmailChange: vi.fn(async (_args: unknown) => 'none'),
  order: [] as string[],
}));

vi.mock('@/lib/auth/platform-admin', () => ({
  checkPlatformAdmin: h.gate,
  checkPlatformConsoleRead: vi.fn(async () => ({ ok: true })),
  isPlatformAdmin: (email: string | null | undefined) =>
    !!email &&
    ['console-admin@example.test', 'other-admin@example.test'].includes(email.trim().toLowerCase()),
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdmin }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastSessionsRevoked: h.broadcast }));
vi.mock('@/lib/auth/password-reset-email', () => ({ sendPasswordResetEmail: h.sendReset }));
// S121 N2: the pending email change a forced reset cancels.
vi.mock('@/server/services/email-change', () => ({
  cancelEmailChangeAfterPasswordSet: h.cancelEmailChange,
}));

import {
  endAllMemberSessions,
  endOneMemberSession,
  forceMemberPasswordReset,
} from './session-tools';

let calls: Call[] = [];

interface World {
  org: boolean;
  member: boolean;
  membershipError: unknown;
  profileEmail: string | null;
  authEmail: string | null;
  authError: unknown;
  sessions: () => Answer;
  revokeOne: (args: Record<string, unknown>) => Answer;
  revokeAll: () => Answer;
  updateUser: () => { data: unknown; error: unknown };
  profileError: unknown;
  auditError: unknown;
}
let world: World;

function sessionRow(id: string, signedIn: string) {
  return {
    id,
    user_agent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/133.0',
    ip: '198.51.100.20',
    created_at: signedIn,
    refreshed_at: null,
    aal: 'aal1',
    not_after: null,
    custom_name: 'Front desk',
  };
}

function answerFor(c: Extract<Call, { kind: 'from' }>): Answer {
  switch (c.table) {
    case 'organizations':
      return { data: world.org ? { id: ORG, name: 'Example Learning Co' } : null, error: null };
    case 'organization_members':
      if (world.membershipError) return { data: null, error: world.membershipError };
      return {
        data: world.member
          ? {
              role: 'staff',
              user_profiles: {
                full_name: 'Riley Example',
                email: world.profileEmail,
                disabled_at: null,
              },
            }
          : null,
        error: null,
      };
    case 'user_profiles':
      if (world.profileError) return { data: null, error: world.profileError };
      return { data: { id: MEMBER, email: world.profileEmail }, error: null };
    case 'platform_admin_audit':
      h.order.push('audit');
      return { data: null, error: world.auditError };
    default:
      return { data: null, error: { code: 'unexpected table' } };
  }
}

/** A service client whose every query, function call and Auth admin call is recorded. */
function fakeAdmin() {
  return {
    from(table: string) {
      const c: Extract<Call, { kind: 'from' }> = { kind: 'from', table, ops: [] };
      calls.push(c);
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') {
              return (res: (v: Answer) => unknown, rej: (e: unknown) => unknown) =>
                Promise.resolve()
                  .then(() => answerFor(c))
                  .then(res, rej);
            }
            return (...args: unknown[]) => {
              c.ops.push([String(prop), args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ kind: 'rpc', fn, args });
      h.order.push(fn);
      if (fn === 'admin_list_user_sessions') return world.sessions();
      if (fn === 'admin_revoke_session') return world.revokeOne(args);
      if (fn === 'admin_revoke_user_sessions') return world.revokeAll();
      return { data: null, error: { code: 'unexpected function' } };
    },
    auth: {
      admin: {
        async getUserById(id: string) {
          calls.push({ kind: 'auth', method: 'getUserById', args: [id] });
          if (world.authError) return { data: { user: null }, error: world.authError };
          return { data: { user: { id, email: world.authEmail } }, error: null };
        },
        async updateUserById(id: string, attrs: unknown) {
          calls.push({ kind: 'auth', method: 'updateUserById', args: [id, attrs] });
          h.order.push('updateUserById');
          return world.updateUser();
        },
      },
    },
  };
}

const auditInserts = () =>
  calls
    .filter(
      (c): c is Extract<Call, { kind: 'from' }> =>
        c.kind === 'from' && c.table === 'platform_admin_audit',
    )
    .map((c) => c.ops.find(([m]) => m === 'insert')?.[1][0] as Record<string, unknown>)
    .filter(Boolean);
const rpcs = () => calls.filter((c) => c.kind === 'rpc').map((c) => (c as { fn: string }).fn);
const authCalls = () =>
  calls.filter((c) => c.kind === 'auth').map((c) => (c as { method: string }).method);

/** Nothing was changed: no write, no acting function, no Auth change, no message to a device. */
function expectNothingChanged() {
  for (const c of calls) {
    if (c.kind === 'from') {
      for (const [m] of c.ops) expect(['insert', 'update', 'delete', 'upsert']).not.toContain(m);
    }
    if (c.kind === 'rpc') expect(c.fn).toBe('admin_list_user_sessions');
    if (c.kind === 'auth') expect(c.method).toBe('getUserById');
  }
  expect(h.broadcast).not.toHaveBeenCalled();
  expect(h.sendReset).not.toHaveBeenCalled();
}

const GATE_OK = {
  ok: true,
  session: {
    userId: ADMIN,
    email: ADMIN_EMAIL,
    fullName: null,
    avatarUrl: null,
    defaultOrganizationId: null,
  },
  verifiedEmail: ADMIN_EMAIL,
  verifiedUserId: ADMIN,
  stepUpAt: '2026-11-29T20:55:00.000Z',
};

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  h.order = [];
  h.gate.mockImplementation(async () => {
    h.order.push('gate');
    return GATE_OK;
  });
  h.createAdmin.mockImplementation(() => fakeAdmin());
  h.sendReset.mockImplementation(async () => {
    h.order.push('send');
    return true;
  });
  h.broadcast.mockImplementation(async () => {
    h.order.push('broadcast');
  });
  h.cancelEmailChange.mockImplementation(async () => {
    h.order.push('email_change_cancel');
    return 'none';
  });
  world = {
    org: true,
    member: true,
    membershipError: null,
    profileEmail: MEMBER_EMAIL,
    authEmail: MEMBER_EMAIL,
    authError: null,
    sessions: () => ({
      data: [sessionRow(SESSION_A, SIGNED_A), sessionRow(SESSION_B, SIGNED_B)],
      error: null,
    }),
    revokeOne: (args) => ({ data: args.p_user_id, error: null }),
    revokeAll: () => ({ data: [SESSION_A, SESSION_B], error: null }),
    updateUser: () => ({ data: { user: { id: MEMBER } }, error: null }),
    profileError: null,
    auditError: null,
  };
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

const oneInput = (over: Record<string, unknown> = {}) => ({
  organizationId: ORG,
  userId: MEMBER,
  session: { ref: '5e55a001', signedInAt: SIGNED_A },
  ...over,
});
const accountInput = (over: Record<string, unknown> = {}) => ({
  organizationId: ORG,
  userId: MEMBER,
  confirmEmail: MEMBER_EMAIL,
  ...over,
});

const TOOLS = [
  {
    name: 'endOneMemberSession (T2a)',
    run: (over: Record<string, unknown> = {}) => endOneMemberSession(oneInput(over)),
  },
  {
    name: 'endAllMemberSessions (T2b)',
    run: (over: Record<string, unknown> = {}) => endAllMemberSessions(accountInput(over)),
  },
  {
    name: 'forceMemberPasswordReset (T3)',
    run: (over: Record<string, unknown> = {}) => forceMemberPasswordReset(accountInput(over)),
  },
] as const;

for (const tool of TOOLS) {
  describe(`${tool.name}: nothing is changed before every check passed`, () => {
    it('the gate first: a refusal never makes the service client', async () => {
      h.gate.mockResolvedValue({ ok: false, reason: 'forbidden' });
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_authorized' });
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it('a stale code answers the step-up, and nothing is read', async () => {
      h.gate.mockResolvedValue({ ok: false, reason: 'aal2_required' });
      await expect(tool.run()).resolves.toEqual({
        ok: false,
        code: 'not_authorized',
        stepUp: true,
      });
      expect(h.createAdmin).not.toHaveBeenCalled();
    });

    it('the gate runs before the input is looked at', async () => {
      h.gate.mockResolvedValue({ ok: false, reason: 'forbidden' });
      await expect(tool.run({ userId: 'not-an-id' })).resolves.toEqual({
        ok: false,
        code: 'not_authorized',
      });
      expect(h.gate).toHaveBeenCalledTimes(1);
    });

    it("a verified id that is not the session's account is refused", async () => {
      h.gate.mockResolvedValue({ ...GATE_OK, verifiedUserId: MEMBER });
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_authorized' });
      expect(h.createAdmin).not.toHaveBeenCalled();
    });

    it('ids that are not uuids, or an extra field: invalid, and the service client is never made', async () => {
      for (const over of [
        { userId: 'not-an-id' },
        { organizationId: `${ORG}x` },
        { userId: "' or 1=1 --" },
        { extra: true },
      ]) {
        await expect(tool.run(over)).resolves.toEqual({ ok: false, code: 'invalid' });
      }
      expect(h.createAdmin).not.toHaveBeenCalled();
    });

    it("the admin's own account is refused before anything is read", async () => {
      await expect(tool.run({ userId: ADMIN })).resolves.toEqual({
        ok: false,
        code: 'protected_admin',
      });
      expect(h.createAdmin).not.toHaveBeenCalled();
    });

    it('not an accepted member of the organization: refused after the lookup alone', async () => {
      world.member = false;
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_member' });
      expect(calls.map((c) => (c.kind === 'from' ? c.table : c.kind)).sort()).toEqual([
        'organization_members',
        'organizations',
      ]);
      expect(authCalls()).toEqual([]);
      expectNothingChanged();
    });

    it('an organization that is not there: refused the same way', async () => {
      world.org = false;
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_member' });
      expectNothingChanged();
    });

    it('a membership that cannot be checked: nothing is changed, reported by its code', async () => {
      world.membershipError = { code: '57014', message: 'canceling statement' };
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_checked' });
      expectNothingChanged();
      expect(h.report).toHaveBeenCalledTimes(1);
      expect(h.report.mock.calls[0]?.[1]).toMatchObject({
        tag: 'platform.session-tools',
        extra: { step: 'membership', code: '57014' },
      });
    });

    it("an allowlisted account (by Auth's own address, for the same id) is refused before any write", async () => {
      // The profile says an ordinary address; Auth says an allowlisted one.
      world.authEmail = OTHER_ADMIN_EMAIL;
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'protected_admin' });
      expect(calls).toContainEqual({ kind: 'auth', method: 'getUserById', args: [MEMBER] });
      expect(authCalls()).toEqual(['getUserById']);
      expect(rpcs()).toEqual([]);
      expectNothingChanged();
      expect(auditInserts()).toEqual([]);
    });

    it('an account Auth cannot read: nothing is changed', async () => {
      world.authError = { status: 500, code: 'unexpected_failure' };
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_checked' });
      expect(rpcs()).toEqual([]);
      expectNothingChanged();
    });
  });
}

describe('endOneMemberSession (T2a): one session, found again on the server', () => {
  it('ends the one matching session, tells its device, and writes ONE record with the 8-character prefix', async () => {
    await expect(endOneMemberSession(oneInput())).resolves.toEqual({ ok: true, recorded: true });
    expect(h.order).toEqual([
      'gate',
      'admin_list_user_sessions',
      'admin_revoke_session',
      'broadcast',
      'audit',
    ]);
    expect(calls).toContainEqual({
      kind: 'rpc',
      fn: 'admin_list_user_sessions',
      args: { p_user_id: MEMBER },
    });
    expect(calls).toContainEqual({
      kind: 'rpc',
      fn: 'admin_revoke_session',
      args: { p_session_id: SESSION_A, p_user_id: MEMBER },
    });
    expect(h.broadcast).toHaveBeenCalledTimes(1);
    expect(h.broadcast).toHaveBeenCalledWith(MEMBER, {
      sessionIds: [SESSION_A],
    });
    expect(auditInserts()).toEqual([
      {
        actor_user_id: ADMIN,
        actor_email: ADMIN_EMAIL,
        action: 'user_sessions_ended',
        target_organization_id: ORG,
        target_user_id: MEMBER,
        detail: { scope: 'one', session: '5e55a001' },
      },
    ]);
    // Nothing else was written, and no Auth change was made.
    expect(authCalls()).toEqual(['getUserById']);
  });

  it('a row the list no longer has (or whose sign-in time differs): refused, and the end is never called', async () => {
    for (const session of [
      { ref: '5e55c003', signedInAt: SIGNED_A },
      { ref: '5e55a001', signedInAt: SIGNED_B },
      { ref: '5e55a001', signedInAt: null },
    ]) {
      calls = [];
      await expect(endOneMemberSession(oneInput({ session }))).resolves.toEqual({
        ok: false,
        code: 'session_not_listed',
      });
      expect(rpcs()).toEqual(['admin_list_user_sessions']);
      expectNothingChanged();
    }
  });

  it('two sessions matching the same row: refused, nothing ended', async () => {
    const twin = '5e55a001-1111-4000-8000-00000000aa02';
    world.sessions = () => ({
      data: [sessionRow(SESSION_A, SIGNED_A), sessionRow(twin, SIGNED_A)],
      error: null,
    });
    await expect(endOneMemberSession(oneInput())).resolves.toEqual({
      ok: false,
      code: 'session_not_listed',
    });
    expect(rpcs()).toEqual(['admin_list_user_sessions']);
  });

  it('a handle that is not 8 hex characters, or a time too long: invalid', async () => {
    for (const session of [
      { ref: SESSION_A, signedInAt: SIGNED_A },
      { ref: '5E55A001', signedInAt: SIGNED_A },
      { ref: '5e55a00', signedInAt: SIGNED_A },
      { ref: '5e55a001', signedInAt: 'x'.repeat(65) },
      { ref: '5e55a001', signedInAt: SIGNED_A, id: SESSION_A },
    ]) {
      await expect(endOneMemberSession(oneInput({ session }))).resolves.toEqual({
        ok: false,
        code: 'invalid',
      });
    }
    expect(h.createAdmin).not.toHaveBeenCalled();
  });

  it('a null answer: nothing ended, said plainly; no message to a device, no record', async () => {
    world.revokeOne = () => ({ data: null, error: null });
    await expect(endOneMemberSession(oneInput())).resolves.toEqual({
      ok: false,
      code: 'already_ended',
    });
    expect(h.broadcast).not.toHaveBeenCalled();
    expect(auditInserts()).toEqual([]);
  });

  it('an answer naming another account: reported as a failure, no message to a device, no record', async () => {
    world.revokeOne = () => ({ data: '0e000000-0000-4000-8000-0000000000c9', error: null });
    await expect(endOneMemberSession(oneInput())).resolves.toEqual({
      ok: false,
      code: 'other_account',
    });
    expect(h.broadcast).not.toHaveBeenCalled();
    expect(auditInserts()).toEqual([]);
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      extra: { tool: 'end_one', step: 'answer', code: 'other_account' },
    });
  });

  it("the end's errors, each answered by its code; nothing told, nothing recorded", async () => {
    for (const [code, want] of [
      ['55P03', 'busy'],
      ['42883', 'not_available'],
      ['PGRST202', 'not_available'],
      ['42501', 'end_failed'],
    ] as const) {
      vi.clearAllMocks();
      calls = [];
      world.revokeOne = () => ({ data: null, error: { code, message: 'raw database text' } });
      await expect(endOneMemberSession(oneInput())).resolves.toEqual({ ok: false, code: want });
      expect(h.broadcast).not.toHaveBeenCalled();
      expect(auditInserts()).toEqual([]);
      expect(JSON.stringify(h.report.mock.calls)).not.toContain('raw database text');
    }
  });

  it('NO ANSWER for the end: unknown, nothing told, ONE record of the attempt', async () => {
    world.revokeOne = () => ({ data: null, error: { message: 'fetch failed' } });
    await expect(endOneMemberSession(oneInput())).resolves.toEqual({
      ok: false,
      code: 'end_unknown',
      recorded: true,
    });
    expect(h.broadcast).not.toHaveBeenCalled();
    expect(auditInserts()).toEqual([
      {
        actor_user_id: ADMIN,
        actor_email: ADMIN_EMAIL,
        action: 'user_sessions_ended',
        target_organization_id: ORG,
        target_user_id: MEMBER,
        detail: { outcome: 'unknown', step: 'end_one', session: '5e55a001' },
      },
    ]);
  });

  it('a database older than 0485 (no list function): not available, and the end is never called', async () => {
    world.sessions = () => ({ data: null, error: { code: 'PGRST202', message: 'x' } });
    await expect(endOneMemberSession(oneInput())).resolves.toEqual({
      ok: false,
      code: 'not_available',
    });
    expect(rpcs()).toEqual(['admin_list_user_sessions']);
    expectNothingChanged();
  });

  it('ended, but the record could not be written: said, never hidden', async () => {
    world.auditError = { code: '23514', message: 'check constraint' };
    await expect(endOneMemberSession(oneInput())).resolves.toEqual({ ok: true, recorded: false });
    expect(h.broadcast).toHaveBeenCalledTimes(1);
  });

  it('the full session id never reaches an answer, a report, a log line or the record', async () => {
    const results = [await endOneMemberSession(oneInput())];
    world.revokeOne = () => ({ data: null, error: { code: 'XX000', message: SESSION_A } });
    results.push(await endOneMemberSession(oneInput()));
    world.revokeOne = () => ({ data: SESSION_B, error: null });
    results.push(await endOneMemberSession(oneInput()));
    const outside = JSON.stringify({
      results,
      reports: h.report.mock.calls,
      logs: consoleSpies.map((s) => s.mock.calls),
      audit: auditInserts(),
    });
    for (const id of [SESSION_A, SESSION_B]) {
      expect(outside).not.toContain(id);
      expect(outside).not.toContain(id.slice(8));
    }
    expect(outside).not.toContain('198.51.100.20');
    expect(outside).not.toContain('Front desk');
  });
});

describe('endAllMemberSessions (T2b): every session, with the typed address', () => {
  it("the typed address must be the account's sign-in address (case and spaces aside); nothing changes otherwise", async () => {
    await expect(
      endAllMemberSessions(accountInput({ confirmEmail: 'someone-else@example.test' })),
    ).resolves.toEqual({ ok: false, code: 'email_mismatch' });
    expectNothingChanged();
    calls = [];
    await expect(
      endAllMemberSessions(accountInput({ confirmEmail: '  Riley@Example.TEST ' })),
    ).resolves.toMatchObject({ ok: true });
  });

  it('a profile address that differs: the sign-in address works, the profile address is refused', async () => {
    world.profileEmail = 'riley.old@example.test';
    await expect(
      endAllMemberSessions(accountInput({ confirmEmail: 'riley.old@example.test' })),
    ).resolves.toEqual({ ok: false, code: 'email_mismatch' });
    expectNothingChanged();
    calls = [];
    await expect(endAllMemberSessions(accountInput())).resolves.toMatchObject({
      ok: true,
      ended: 2,
    });
  });

  it('an account with no address cannot be confirmed: nothing changes', async () => {
    world.authEmail = null;
    await expect(endAllMemberSessions(accountInput())).resolves.toEqual({
      ok: false,
      code: 'no_email',
    });
    expectNothingChanged();
  });

  it('ends every session, tells every device, and writes ONE record with the count', async () => {
    await expect(endAllMemberSessions(accountInput())).resolves.toEqual({
      ok: true,
      ended: 2,
      recorded: true,
    });
    expect(calls).toContainEqual({
      kind: 'rpc',
      fn: 'admin_revoke_user_sessions',
      args: { p_target_user_id: MEMBER },
    });
    expect(h.broadcast).toHaveBeenCalledWith(MEMBER, {
      keepId: null,
    });
    expect(auditInserts()).toEqual([
      {
        actor_user_id: ADMIN,
        actor_email: ADMIN_EMAIL,
        action: 'user_sessions_ended',
        target_organization_id: ORG,
        target_user_id: MEMBER,
        detail: { scope: 'all', count: 2 },
      },
    ]);
    expect(authCalls()).toEqual(['getUserById']);
  });

  it('a database older than 0485: refused before anything changes (its record would be refused)', async () => {
    for (const code of ['42883', 'PGRST202']) {
      calls = [];
      world.sessions = () => ({ data: null, error: { code, message: 'x' } });
      await expect(endAllMemberSessions(accountInput())).resolves.toEqual({
        ok: false,
        code: 'not_available',
      });
      expectNothingChanged();
      expect(auditInserts()).toEqual([]);
    }
  });

  it('the list failing for another reason does not hold the press up', async () => {
    world.sessions = () => ({ data: null, error: { code: '55P03', message: 'x' } });
    await expect(endAllMemberSessions(accountInput())).resolves.toEqual({
      ok: true,
      ended: 2,
      recorded: true,
    });
  });

  it('none was active: answered, and no record', async () => {
    world.revokeAll = () => ({ data: [], error: null });
    await expect(endAllMemberSessions(accountInput())).resolves.toEqual({
      ok: true,
      ended: 0,
      recorded: false,
    });
    expect(auditInserts()).toEqual([]);
  });

  it('NO ANSWER (a thrown error or an error without a database code): unknown, nothing told, ONE record of the attempt', async () => {
    for (const answer of [
      () => ({ data: null, error: { message: 'TypeError: fetch failed', code: '' } }),
      () => ({ data: null, error: { message: 'aborted' } }),
    ]) {
      calls = [];
      vi.clearAllMocks();
      world.revokeAll = answer;
      await expect(endAllMemberSessions(accountInput())).resolves.toEqual({
        ok: false,
        code: 'end_unknown',
        recorded: true,
      });
      expect(h.broadcast).not.toHaveBeenCalled();
      expect(auditInserts()).toEqual([
        {
          actor_user_id: ADMIN,
          actor_email: ADMIN_EMAIL,
          action: 'user_sessions_ended',
          target_organization_id: ORG,
          target_user_id: MEMBER,
          detail: { outcome: 'unknown', step: 'end_all' },
        },
      ]);
    }
  });

  it('the end failed: answered, nothing told, no record', async () => {
    world.revokeAll = () => ({ data: null, error: { code: '57014', message: 'x' } });
    await expect(endAllMemberSessions(accountInput())).resolves.toEqual({
      ok: false,
      code: 'end_failed',
    });
    expect(h.broadcast).not.toHaveBeenCalled();
    expect(auditInserts()).toEqual([]);
  });
});

describe('forceMemberPasswordReset (T3): new password, every session, the reset email', () => {
  const passwordsSet = () =>
    calls
      .filter((c) => c.kind === 'auth' && c.method === 'updateUserById')
      .map((c) => ((c as { args: unknown[] }).args[1] as { password: string }).password);

  it('in order: the password, the sessions, the email; ONE record saying which steps happened', async () => {
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toEqual({
      ok: true,
      steps: {
        passwordReplaced: true,
        sessionsEnded: true,
        sessionsCount: 2,
        sessionsCapped: false,
        devicesTold: true,
        sessionsRemaining: null,
        resetEmailSent: true,
      },
      email: MEMBER_EMAIL,
      recorded: true,
    });
    expect(h.order).toEqual([
      'gate',
      // 0485 is in place (the words recorded below are its own).
      'admin_list_user_sessions',
      'updateUserById',
      'admin_revoke_user_sessions',
      'broadcast',
      // S121 N2: a pending email change is cancelled once the password is replaced.
      'email_change_cancel',
      'send',
      'audit',
    ]);
    expect(calls).toContainEqual({
      kind: 'auth',
      method: 'updateUserById',
      args: [MEMBER, { password: expect.any(String) }],
    });
    expect(h.sendReset).toHaveBeenCalledWith(MEMBER_EMAIL);
    // Exactly one record: the reset sender's own row is not written.
    expect(auditInserts()).toEqual([
      {
        actor_user_id: ADMIN,
        actor_email: ADMIN_EMAIL,
        action: 'user_password_reset_forced',
        target_organization_id: ORG,
        target_user_id: MEMBER,
        detail: {
          password_replaced: true,
          sessions_ended: true,
          sessions_count: 2,
          sessions_capped: false,
          sessions_remaining: null,
          devices_told: true,
          reset_email_sent: true,
          email_change: 'none',
        },
      },
    ]);
  });

  it("Auth's own password update ends the sessions (as GoTrue does): the count is still what the account had, and they are said to be ended", async () => {
    let live = true;
    world.sessions = () => ({
      data: live ? [sessionRow(SESSION_A, SIGNED_A), sessionRow(SESSION_B, SIGNED_B)] : [],
      error: null,
    });
    world.updateUser = () => {
      live = false;
      world.revokeAll = () => ({ data: [], error: null });
      return { data: { user: { id: MEMBER } }, error: null };
    };
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({
      ok: true,
      steps: { sessionsEnded: true, sessionsCount: 2, devicesTold: true, sessionsRemaining: null },
    });
    expect(auditInserts()[0]?.detail).toMatchObject({
      sessions_ended: true,
      sessions_count: 2,
    });
  });

  it('the account had no session when the press began: zero, and said as zero', async () => {
    world.sessions = () => ({ data: [], error: null });
    world.revokeAll = () => ({ data: [], error: null });
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({ ok: true, steps: { sessionsEnded: true, sessionsCount: 0 } });
  });

  it("the list before the press could not be read: the end step's own count stands, else the count is unknown", async () => {
    world.sessions = () => ({ data: null, error: { code: '55P03', message: 'x' } });
    await expect(forceMemberPasswordReset(accountInput())).resolves.toMatchObject({
      ok: true,
      steps: { sessionsEnded: true, sessionsCount: 2 },
    });
    world.revokeAll = () => ({ data: [], error: null });
    await expect(forceMemberPasswordReset(accountInput())).resolves.toMatchObject({
      ok: true,
      steps: { sessionsEnded: true, sessionsCount: null },
    });
  });

  it('the list was capped: the count says so', async () => {
    const rows = Array.from({ length: 50 }, (_, i) =>
      sessionRow(`5e55c0${String(i).padStart(2, '0')}-0000-4000-8000-00000000cc01`, SIGNED_A),
    );
    world.sessions = () => ({ data: rows, error: null });
    world.revokeAll = () => ({ data: [], error: null });
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({ ok: true, steps: { sessionsCount: 50, sessionsCapped: true } });
    expect(auditInserts()[0]?.detail).toMatchObject({ sessions_count: 50 });
  });

  // Docket S121 follow-up N2: the password the member's old one is replaced by
  // also ends a pending email change, which whoever knew the old password may
  // have chosen. It never undoes or holds up the reset.
  it('the pending email change of the member is cancelled after the password is replaced', async () => {
    await forceMemberPasswordReset(accountInput());
    expect(h.cancelEmailChange).toHaveBeenCalledTimes(1);
    expect(h.cancelEmailChange).toHaveBeenCalledWith({
      userId: MEMBER,
      reason: 'password_reset_forced',
    });
  });

  it('a cancel that failed changes nothing in the answer, and the record says it failed', async () => {
    h.cancelEmailChange.mockResolvedValue('failed');
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({ ok: true, steps: { passwordReplaced: true }, recorded: true });
    expect(auditInserts()[0]!.detail).toMatchObject({ email_change: 'failed' });
  });

  it('a password that was not replaced cancels nothing', async () => {
    world.updateUser = () => ({
      data: null,
      error: { status: 422, code: 'weak_password', message: 'refused' },
    });
    expect((await forceMemberPasswordReset(accountInput())).ok).toBe(false);
    expect(h.cancelEmailChange).not.toHaveBeenCalled();
  });

  it('the new password: at least 32 random bytes, new every time, within Auth limits', async () => {
    await forceMemberPasswordReset(accountInput());
    await forceMemberPasswordReset(accountInput());
    const [first, second] = passwordsSet();
    expect(first).toBeDefined();
    expect(first).not.toBe(second);
    for (const p of [first!, second!]) {
      expect(p).toHaveLength(47);
      // 43 characters of base64url carry the 32 random bytes.
      expect(Buffer.from(p.slice(0, 43), 'base64url')).toHaveLength(32);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p).toMatch(/[^A-Za-z0-9]/);
    }
  });

  it('the new password never appears in an answer, a log line, an error report, a message or the record', async () => {
    const results: unknown[] = [];
    results.push(await forceMemberPasswordReset(accountInput()));
    world.revokeAll = () => ({ data: null, error: { code: '57014', message: 'x' } });
    h.sendReset.mockResolvedValue(false);
    results.push(await forceMemberPasswordReset(accountInput()));
    world.updateUser = () => ({
      data: null,
      error: { status: 422, code: 'weak_password', message: 'refused' },
    });
    results.push(await forceMemberPasswordReset(accountInput()));
    const passwords = passwordsSet();
    expect(passwords).toHaveLength(3);
    const outside = JSON.stringify({
      results,
      reports: h.report.mock.calls.map(([e, c]) => [String(e), (e as Error)?.stack, c]),
      logs: consoleSpies.map((s) => s.mock.calls),
      audit: auditInserts(),
      broadcasts: h.broadcast.mock.calls,
      emails: h.sendReset.mock.calls,
    });
    for (const p of passwords) {
      expect(outside).not.toContain(p);
      expect(outside).not.toContain(p.slice(0, 20));
    }
  });

  it('the password change was REFUSED by Auth (a 4xx answer): NOTHING else is done, and nothing is recorded', async () => {
    world.updateUser = () => ({ data: null, error: { status: 422, code: 'weak_password' } });
    await expect(forceMemberPasswordReset(accountInput())).resolves.toEqual({
      ok: false,
      code: 'password_not_replaced',
    });
    expect(rpcs()).toEqual(['admin_list_user_sessions']);
    expect(h.broadcast).not.toHaveBeenCalled();
    expect(h.sendReset).not.toHaveBeenCalled();
    expect(auditInserts()).toEqual([]);
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      extra: { tool: 'force_reset', step: 'password', code: 'weak_password' },
    });
  });

  it('NO ANSWER for the password step (a throw, a timeout, a 5xx): unknown, nothing else is done, ONE record of the attempt', async () => {
    const noAnswers: Array<() => { data: unknown; error: unknown }> = [
      () => {
        throw new Error('network down');
      },
      () => ({ data: null, error: { name: 'AuthRetryableFetchError', status: 0 } }),
      () => ({ data: null, error: { name: 'AbortError' } }),
      () => ({ data: null, error: { status: 504 } }),
      () => ({ data: null, error: { status: 500, code: 'unexpected_failure' } }),
    ];
    for (const answer of noAnswers) {
      calls = [];
      vi.clearAllMocks();
      world.updateUser = answer;
      await expect(forceMemberPasswordReset(accountInput())).resolves.toEqual({
        ok: false,
        code: 'password_unknown',
        recorded: true,
      });
      expect(rpcs()).toEqual(['admin_list_user_sessions']);
      expect(h.broadcast).not.toHaveBeenCalled();
      expect(h.sendReset).not.toHaveBeenCalled();
      expect(auditInserts()).toEqual([
        {
          actor_user_id: ADMIN,
          actor_email: ADMIN_EMAIL,
          action: 'user_password_reset_forced',
          target_organization_id: ORG,
          target_user_id: MEMBER,
          detail: { outcome: 'unknown', step: 'password' },
        },
      ]);
    }
  });

  it('NO ANSWER and the attempt could not be recorded: said', async () => {
    world.updateUser = () => {
      throw new Error('network down');
    };
    world.auditError = { code: '23514', message: 'x' };
    await expect(forceMemberPasswordReset(accountInput())).resolves.toEqual({
      ok: false,
      code: 'password_unknown',
      recorded: false,
    });
  });

  it('the end step was refused and sessions remain: the email still goes; the answer says how many remain', async () => {
    world.revokeAll = () => ({ data: null, error: { code: '57014', message: 'x' } });
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({
      ok: true,
      steps: {
        passwordReplaced: true,
        sessionsEnded: false,
        sessionsCount: 2,
        devicesTold: false,
        sessionsRemaining: 2,
        resetEmailSent: true,
      },
    });
    expect(h.sendReset).toHaveBeenCalledTimes(1);
    expect(auditInserts()).toHaveLength(1);
    expect(auditInserts()[0]?.detail).toEqual({
      password_replaced: true,
      sessions_ended: false,
      sessions_count: 2,
      sessions_capped: false,
      sessions_remaining: 2,
      devices_told: false,
      reset_email_sent: true,
      email_change: 'none',
    });
  });

  it('the end step failed but the list is empty again (Auth ended them with the password): ended, devices not told', async () => {
    let live = true;
    world.sessions = () => ({
      data: live ? [sessionRow(SESSION_A, SIGNED_A), sessionRow(SESSION_B, SIGNED_B)] : [],
      error: null,
    });
    world.updateUser = () => {
      live = false;
      return { data: { user: { id: MEMBER } }, error: null };
    };
    world.revokeAll = () => {
      throw new Error('network down');
    };
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({
      ok: true,
      steps: {
        sessionsEnded: true,
        sessionsCount: 2,
        devicesTold: false,
        sessionsRemaining: null,
      },
    });
  });

  it('the end step failed and the list cannot be read either: not known, said as such', async () => {
    let reads = 0;
    world.sessions = () => {
      reads += 1;
      return reads === 1
        ? { data: [sessionRow(SESSION_A, SIGNED_A)], error: null }
        : { data: null, error: { code: '55P03', message: 'x' } };
    };
    world.revokeAll = () => ({ data: null, error: { code: '57014', message: 'x' } });
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({
      ok: true,
      steps: { sessionsEnded: false, sessionsCount: 1, sessionsRemaining: null },
    });
  });

  it('the email could not be sent: the password and the sessions stand, and the record says so', async () => {
    h.sendReset.mockResolvedValue(false);
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({
      ok: true,
      steps: { passwordReplaced: true, sessionsEnded: true, resetEmailSent: false },
    });
    expect(auditInserts()).toHaveLength(1);
    expect(auditInserts()[0]?.detail).toMatchObject({ reset_email_sent: false });
    expect(h.report).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        extra: { tool: 'force_reset', step: 'email', code: 'send_failed' },
      }),
    );
  });

  it("the profile's address is not read for the email: the reset goes to the address Auth gave", async () => {
    world.profileError = { code: '57014', message: 'canceling statement' };
    const res = await forceMemberPasswordReset(accountInput());
    expect(res).toMatchObject({ ok: true, steps: { resetEmailSent: true }, email: MEMBER_EMAIL });
    expect(h.sendReset).toHaveBeenCalledWith(MEMBER_EMAIL);
    expect(calls.filter((c) => c.kind === 'from' && c.table === 'user_profiles')).toHaveLength(0);
  });

  it('a database older than 0485: refused before the password is touched', async () => {
    world.sessions = () => ({ data: null, error: { code: 'PGRST202', message: 'x' } });
    await expect(forceMemberPasswordReset(accountInput())).resolves.toEqual({
      ok: false,
      code: 'not_available',
    });
    expectNothingChanged();
    expect(auditInserts()).toEqual([]);
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      extra: { tool: 'force_reset', step: 'not_in_place', code: 'PGRST202' },
    });
  });

  it('a profile address that differs from the sign-in address: the sign-in address is typed, and the reset is addressed to it', async () => {
    world.profileEmail = 'riley.old@example.test';
    const res = await forceMemberPasswordReset(accountInput({ confirmEmail: MEMBER_EMAIL }));
    expect(res).toMatchObject({ ok: true, email: MEMBER_EMAIL, steps: { resetEmailSent: true } });
    expect(h.sendReset).toHaveBeenCalledTimes(1);
    expect(h.sendReset).toHaveBeenCalledWith(MEMBER_EMAIL);
    expect(h.sendReset).not.toHaveBeenCalledWith('riley.old@example.test');
  });

  it('a profile address that differs: typing the PROFILE address is refused before anything changes', async () => {
    world.profileEmail = 'riley.old@example.test';
    await expect(
      forceMemberPasswordReset(accountInput({ confirmEmail: 'riley.old@example.test' })),
    ).resolves.toEqual({ ok: false, code: 'email_mismatch' });
    expectNothingChanged();
    expect(auditInserts()).toEqual([]);
  });

  it('the typed address is wrong: refused before anything changes', async () => {
    await expect(
      forceMemberPasswordReset(accountInput({ confirmEmail: 'riley@example.tes' })),
    ).resolves.toEqual({ ok: false, code: 'email_mismatch' });
    expectNothingChanged();
  });

  it('done, but not recorded: said, never hidden', async () => {
    world.auditError = { code: '23514', message: 'check constraint' };
    await expect(forceMemberPasswordReset(accountInput())).resolves.toMatchObject({
      ok: true,
      recorded: false,
    });
  });
});
