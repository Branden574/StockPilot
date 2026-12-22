// Re-pinned by feat/private-realtime-channels-web: the sessions message goes through broadcastSessionsRevoked(userId, payload).
// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's session tools (S5-R2b: end one session, end all sessions,
 * sign out everywhere and require a new password) through the REAL gate, at
 * every entry point: checkPlatformAdmin({ requireStepUp: true }) in
 * lib/auth/platform-admin, with the real cookie client, the real verified
 * claims (the step-up's age read from them), and below it the real services
 * and audit recorder. Only the outside is faked, at the lowest level: the
 * Auth server (the fixture's ES256 keys), the cookie jar, the allowlist (the
 * env), the session the proxy would have loaded, the service client (every
 * query, function call and Auth admin call recorded), the realtime send and
 * the email sender (so nothing is sent).
 *
 * Allowed: the allowlisted admin with a code entered a minute ago. Refused,
 * with the service client never made, nothing read and nothing written: the
 * admin whose code is 20 minutes old and the admin on a session that has not
 * entered its code (both with the step-up answer, so the dialog asks for the
 * code), a signed-in member and an organization's admin who are not on the
 * allowlist (with a fresh code too), and signed out. An earlier release
 * shipped a route that refused its real user because every test replaced the
 * gate; these cases keep it real. Made-up people only.
 */

const ADMIN_EMAIL = 'console-admin@example.test';
const ADMIN = '0f000000-0000-4000-8000-0000000000ad';
const STAFF_EMAIL = 'staff-member@example.test';
const STAFF = '0f000000-0000-4000-8000-0000000000b2';
const ORG_ADMIN_EMAIL = 'org-admin@example.test';
const ORG_ADMIN = '0f000000-0000-4000-8000-0000000000b3';
const ORG = '0f000000-0000-4000-8000-000000000001';
const TARGET = '0f000000-0000-4000-8000-0000000000c3';
const TARGET_EMAIL = 'riley@example.test';
const SESSION = '5e55d004-0000-4000-8000-00000000dd04';
const SIGNED = '2026-11-28T17:00:00+00:00';

type Who = 'none' | 'admin' | 'staff' | 'org_admin';
const PEOPLE: Record<Exclude<Who, 'none'>, { id: string; email: string }> = {
  admin: { id: ADMIN, email: ADMIN_EMAIL },
  staff: { id: STAFF, email: STAFF_EMAIL },
  org_admin: { id: ORG_ADMIN, email: ORG_ADMIN_EMAIL },
};

type Answer = { data: unknown; error: unknown };
type Call =
  | { kind: 'from'; table: string; ops: Array<[string, unknown[]]> }
  | { kind: 'rpc'; fn: string; args: Record<string, unknown> }
  | { kind: 'auth'; method: string; args: unknown[] };

const h = vi.hoisted(() => ({
  session: 'none' as 'none' | 'admin' | 'staff' | 'org_admin',
  createAdmin: vi.fn(),
  reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  broadcast: vi.fn(async (_c: string, _e: string, _p: unknown) => undefined),
  sendReset: vi.fn(async (_email: string) => true),
}));

let jar = new Map<string, string>();
vi.mock('next/headers', async () => {
  const { cookieStoreOver } = await import('@/test/auth-session-fixture');
  return { cookies: async () => cookieStoreOver(jar), headers: async () => new Headers() };
});
vi.mock('@/lib/env', async () => {
  const f = await import('@/test/auth-session-fixture');
  return {
    env: {
      NEXT_PUBLIC_SUPABASE_URL: f.FIXTURE_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: f.FIXTURE_ANON_KEY,
      STOCKPILOT_PLATFORM_ADMIN_EMAILS: 'console-admin@example.test',
    },
  };
});
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdmin }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastSessionsRevoked: h.broadcast }));
vi.mock('@/lib/auth/password-reset-email', () => ({ sendPasswordResetEmail: h.sendReset }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
// The session the proxy loads for a /platform request: who the request's
// identity header names, or nobody.
vi.mock('@/lib/auth/session', () => {
  const sessionOf = () =>
    h.session === 'none'
      ? null
      : {
          userId: PEOPLE[h.session].id,
          email: PEOPLE[h.session].email,
          fullName: null,
          avatarUrl: null,
          defaultOrganizationId: null,
        };
  return {
    getServerSession: vi.fn(async () => sessionOf()),
    requireSession: vi.fn(async () => {
      const s = sessionOf();
      if (!s) throw new Error('REDIRECT:/signin');
      return s;
    }),
  };
});

import {
  fakeAuthServer,
  makeSigningKey,
  sessionClaims,
  sessionCookies,
  signAccessToken,
  type FakeAuthServer,
  type SigningKey,
} from '@/test/auth-session-fixture';

import {
  endAllMemberSessionsAction,
  endMemberSessionAction,
  forceMemberPasswordResetAction,
} from './session-tools';

let projectKey: SigningKey;
let server: FakeAuthServer;
let calls: Call[] = [];

function answerFor(c: Extract<Call, { kind: 'from' }>): Answer {
  switch (c.table) {
    case 'passkey_bridges':
      return { data: null, error: null };
    case 'organizations':
      return { data: { id: ORG, name: 'Example Learning Co' }, error: null };
    case 'organization_members':
      return {
        data: {
          role: 'staff',
          user_profiles: { full_name: 'Riley Example', email: TARGET_EMAIL, disabled_at: null },
        },
        error: null,
      };
    case 'user_profiles':
      return { data: { id: TARGET, email: TARGET_EMAIL }, error: null };
    case 'platform_admin_audit':
      return { data: null, error: null };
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
      if (fn === 'admin_list_user_sessions') {
        return {
          data: [
            {
              id: SESSION,
              user_agent: null,
              ip: null,
              created_at: SIGNED,
              refreshed_at: null,
              aal: 'aal1',
              not_after: null,
              custom_name: null,
            },
          ],
          error: null,
        };
      }
      if (fn === 'admin_revoke_session') return { data: args.p_user_id, error: null };
      if (fn === 'admin_revoke_user_sessions') return { data: [SESSION], error: null };
      return { data: null, error: { code: 'unexpected function' } };
    },
    auth: {
      admin: {
        async getUserById(id: string) {
          calls.push({ kind: 'auth', method: 'getUserById', args: [id] });
          return { data: { user: { id, email: TARGET_EMAIL } }, error: null };
        },
        async updateUserById(id: string, attrs: unknown) {
          calls.push({ kind: 'auth', method: 'updateUserById', args: [id, attrs] });
          return { data: { user: { id } }, error: null };
        },
      },
    },
  };
}

beforeAll(async () => {
  projectKey = await makeSigningKey('project-kid-1');
});

beforeEach(() => {
  jar = new Map();
  calls = [];
  h.session = 'none';
  h.createAdmin.mockReset();
  h.createAdmin.mockImplementation(() => fakeAdmin());
  h.reportError.mockClear();
  h.broadcast.mockClear();
  h.sendReset.mockClear();
  server = fakeAuthServer(projectKey);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    server.fetch(input as string, init),
  );
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Sign the jar in as `who` at `aal`, the second factor entered `codeAgeSeconds` ago. */
async function signIn(who: Exclude<Who, 'none'>, aal: 'aal1' | 'aal2', codeAgeSeconds = 60) {
  const claims = sessionClaims({
    sub: PEOPLE[who].id,
    email: PEOPLE[who].email,
    aal,
    ...(aal === 'aal2' ? { totpAgeSeconds: codeAgeSeconds } : {}),
  });
  jar = sessionCookies(await signAccessToken(projectKey, claims), claims);
  h.session = who;
}

const auditRows = () =>
  calls
    .filter(
      (c): c is Extract<Call, { kind: 'from' }> =>
        c.kind === 'from' && c.table === 'platform_admin_audit',
    )
    .map((c) => c.ops.find(([m]) => m === 'insert')?.[1][0] as Record<string, unknown>);

const ENTRY_POINTS: ReadonlyArray<{
  name: string;
  run: () => Promise<
    | { ok: true; data: { message: string } }
    | { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } }
  >;
  /** What an allowed press changes, besides its one record. */
  changes: () => void;
  word: string;
  detail: Record<string, unknown>;
}> = [
  {
    name: 'endMemberSessionAction (end one session)',
    run: () =>
      endMemberSessionAction({
        organizationId: ORG,
        userId: TARGET,
        session: { ref: '5e55d004', signedInAt: SIGNED },
      }),
    changes: () => {
      expect(calls).toContainEqual({
        kind: 'rpc',
        fn: 'admin_revoke_session',
        args: { p_session_id: SESSION, p_user_id: TARGET },
      });
      expect(h.broadcast).toHaveBeenCalledWith(TARGET, {
        sessionIds: [SESSION],
      });
    },
    word: 'user_sessions_ended',
    detail: { scope: 'one', session: '5e55d004' },
  },
  {
    name: 'endAllMemberSessionsAction (end all sessions)',
    run: () =>
      endAllMemberSessionsAction({
        organizationId: ORG,
        userId: TARGET,
        confirmEmail: TARGET_EMAIL,
      }),
    changes: () => {
      expect(calls).toContainEqual({
        kind: 'rpc',
        fn: 'admin_revoke_user_sessions',
        args: { p_target_user_id: TARGET },
      });
    },
    word: 'user_sessions_ended',
    detail: { scope: 'all', count: 1 },
  },
  {
    name: 'forceMemberPasswordResetAction (sign out everywhere and require a new password)',
    run: () =>
      forceMemberPasswordResetAction({
        organizationId: ORG,
        userId: TARGET,
        confirmEmail: TARGET_EMAIL,
      }),
    changes: () => {
      expect(calls).toContainEqual({
        kind: 'auth',
        method: 'updateUserById',
        args: [TARGET, { password: expect.any(String) }],
      });
      expect(calls).toContainEqual({
        kind: 'rpc',
        fn: 'admin_revoke_user_sessions',
        args: { p_target_user_id: TARGET },
      });
      expect(h.sendReset).toHaveBeenCalledTimes(1);
      expect(h.sendReset).toHaveBeenCalledWith(TARGET_EMAIL);
    },
    word: 'user_password_reset_forced',
    detail: {
      password_replaced: true,
      sessions_ended: true,
      sessions_count: 1,
      sessions_capped: false,
      sessions_remaining: null,
      devices_told: true,
      reset_email_sent: true,
      // S121 N2: the member had no pending email change.
      email_change: 'none',
    },
  },
];

for (const entry of ENTRY_POINTS) {
  describe(`${entry.name} through the real checkPlatformAdmin({ requireStepUp: true })`, () => {
    it('the platform admin with a code entered a minute ago: done, and ONE record', async () => {
      await signIn('admin', 'aal2', 60);
      const res = await entry.run();
      expect(res.ok).toBe(true);
      // The real gate asked Auth who this is, and read the bridge record.
      expect(server.calls['/user']).toBeGreaterThan(0);
      expect(calls.some((c) => c.kind === 'from' && c.table === 'passkey_bridges')).toBe(true);
      entry.changes();
      expect(auditRows()).toEqual([
        {
          actor_user_id: ADMIN,
          actor_email: ADMIN_EMAIL,
          action: entry.word,
          target_organization_id: ORG,
          target_user_id: TARGET,
          detail: entry.detail,
        },
      ]);
    });

    it('the admin whose code is 20 minutes old: the step-up answer; nothing read or written', async () => {
      await signIn('admin', 'aal2', 20 * 60);
      const res = await entry.run();
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.details).toMatchObject({ reason: 'aal2_required' });
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      expect(h.broadcast).not.toHaveBeenCalled();
      expect(h.sendReset).not.toHaveBeenCalled();
    });

    it('the allowlisted admin on a session that has not entered its code (aal1): the step-up answer; nothing read or written', async () => {
      await signIn('admin', 'aal1');
      const res = await entry.run();
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.details).toMatchObject({ reason: 'aal2_required' });
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it('a signed-in member who is not on the allowlist, with a fresh code: refused; nothing read or written', async () => {
      await signIn('staff', 'aal2', 60);
      const res = await entry.run();
      expect(res).toEqual({
        ok: false,
        error: {
          code: 'forbidden',
          message: 'Not authorized.',
          details: { code: 'not_authorized' },
        },
      });
      // Refused by the allowlist on the address Auth verified, not by a stub.
      expect(server.calls['/user']).toBeGreaterThan(0);
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it("an organization's admin (not on the allowlist), with a fresh code: refused; nothing read or written", async () => {
      await signIn('org_admin', 'aal2', 60);
      const res = await entry.run();
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.code).toBe('forbidden');
      expect(res.error.details?.reason).toBeUndefined();
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it('signed out: sent to sign in; nothing read or written, nothing asked of Auth', async () => {
      await expect(entry.run()).rejects.toThrow('REDIRECT:/signin');
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      expect(server.calls['/user'] ?? 0).toBe(0);
    });
  });
}
