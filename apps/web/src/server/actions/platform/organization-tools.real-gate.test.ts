// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's organization tools (S5-R2b part 2: pause, release and revoke
 * one API key; require the authenticator for everyone, and restore the rule)
 * through the REAL gate, at every entry point: checkPlatformAdmin({
 * requireStepUp: true }) in lib/auth/platform-admin, with the real cookie
 * client, the real verified claims (the step-up's age read from them), and
 * below it the real services and audit recorder. Only the outside is faked,
 * at the lowest level: the Auth server (the fixture's ES256 keys), the cookie
 * jar, the allowlist (the env), the session the proxy would have loaded, and
 * the service client (every query recorded).
 *
 * Allowed: the allowlisted admin with a code entered a minute ago. Refused,
 * with the service client never made, nothing read and nothing written: the
 * admin whose code is 20 minutes old and the admin on a session that has not
 * entered its code (both with the step-up answer, so the dialog asks for the
 * code), a signed-in member and an organization's admin who are not on the
 * allowlist (with a fresh code too), and signed out. Made-up organizations,
 * keys and people only.
 */

const ADMIN_EMAIL = 'console-admin@example.test';
const ADMIN = '0f100000-0000-4000-8000-0000000000ad';
const STAFF_EMAIL = 'staff-member@example.test';
const STAFF = '0f100000-0000-4000-8000-0000000000b2';
const ORG_ADMIN_EMAIL = 'org-admin@example.test';
const ORG_ADMIN = '0f100000-0000-4000-8000-0000000000b3';
const ORG = '0f100000-0000-4000-8000-000000000001';
const KEY = '0f100000-0000-4000-8000-0000000000c1';
const PREFIX = 'sk_live_0f1c0001';
const PAUSED_AT = '2026-11-29T10:00:00.000Z';

type Who = 'none' | 'admin' | 'staff' | 'org_admin';
const PEOPLE: Record<Exclude<Who, 'none'>, { id: string; email: string }> = {
  admin: { id: ADMIN, email: ADMIN_EMAIL },
  staff: { id: STAFF, email: STAFF_EMAIL },
  org_admin: { id: ORG_ADMIN, email: ORG_ADMIN_EMAIL },
};

type Answer = { data: unknown; error: unknown };
type Call = { kind: 'from'; table: string; ops: Array<[string, unknown[]]> };

const h = vi.hoisted(() => ({
  session: 'none' as 'none' | 'admin' | 'staff' | 'org_admin',
  createAdmin: vi.fn(),
  reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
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
  pauseOrgApiKeyAction,
  releaseOrgApiKeyAction,
  requireOrgAuthenticatorAction,
  restoreOrgAuthenticatorRuleAction,
  revokeOrgApiKeyAction,
} from './organization-tools';

let projectKey: SigningKey;
let server: FakeAuthServer;
let calls: Call[] = [];
/** The key's expiry and the organization's rule as the database answers them. */
let keyExpiresAt: string | null = null;
/** The platform's pause on the key row (0486), as the database answers it. */
let keyPausedAt: string | null = null;
/** Each call of 0486's key functions, with its arguments. */
let fnCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
let policy = 'admins_required';
/** The platform's own records the tools read (pause and raise). */
let records: Array<Record<string, unknown>> = [];

const has = (c: Call, m: string) => c.ops.some(([op]) => op === m);

function answerFor(c: Call): Answer {
  switch (c.table) {
    case 'passkey_bridges':
      return { data: null, error: null };
    case 'api_keys':
      if (has(c, 'update')) return { data: [{ id: KEY }], error: null };
      return {
        data: {
          id: KEY,
          key_prefix: PREFIX,
          expires_at: keyExpiresAt,
          revoked_at: null,
          platform_paused_at: keyPausedAt,
          platform_paused_until: null,
          platform_paused_by: keyPausedAt ? ADMIN : null,
        },
        error: null,
      };
    case 'organizations':
      if (has(c, 'update')) return { data: [{ id: ORG }], error: null };
      return { data: { id: ORG, name: 'Example Learning Co', mfa_policy: policy }, error: null };
    case 'platform_admin_audit':
      if (has(c, 'insert')) return { data: null, error: null };
      return { data: records, error: null };
    case 'audit_logs':
      return { data: [], error: null };
    default:
      return { data: null, error: { code: 'unexpected table' } };
  }
}

/**
 * The readiness probe (0485's session list: an account that does not exist
 * has no sessions), and 0486's two key functions, answering as they do.
 */
const rpc = async (fn: string, args: Record<string, unknown> = {}) => {
  if (fn === 'admin_list_user_sessions') return { data: [], error: null };
  fnCalls.push({ fn, args });
  const key = {
    key_id: KEY,
    organization_id: ORG,
    key_prefix: PREFIX,
    expires_at: null,
    revoked_at: null,
  };
  if (fn === 'admin_pause_api_key') {
    return {
      data: {
        paused: true,
        refused: null,
        ...key,
        paused_at: '2026-11-29T10:00:00.4+00:00',
        paused_until: null,
        paused_by: args.p_by,
      },
      error: null,
    };
  }
  if (fn === 'admin_release_api_key') {
    return {
      data: {
        released: true,
        refused: null,
        ...key,
        paused_at: keyPausedAt,
        paused_until: null,
        paused_by: ADMIN,
        released_at: '2026-11-29T10:05:00+00:00',
      },
      error: null,
    };
  }
  throw new Error(`unexpected function ${fn}`);
};

/** A service client whose every query is recorded; no Auth admin or function call exists on it. */
function fakeAdmin() {
  return {
    rpc,
    from(table: string) {
      const c: Call = { kind: 'from', table, ops: [] };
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
  };
}

beforeAll(async () => {
  projectKey = await makeSigningKey('project-kid-1');
});

beforeEach(() => {
  jar = new Map();
  calls = [];
  keyExpiresAt = null;
  keyPausedAt = null;
  fnCalls = [];
  policy = 'admins_required';
  records = [];
  h.session = 'none';
  h.createAdmin.mockReset();
  h.createAdmin.mockImplementation(() => fakeAdmin());
  h.reportError.mockClear();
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
    .filter((c) => c.table === 'platform_admin_audit' && has(c, 'insert'))
    .map((c) => c.ops.find(([m]) => m === 'insert')?.[1][0] as Record<string, unknown>);
const writesOf = (table: string) => calls.filter((c) => c.table === table && has(c, 'update'));

const ENTRY_POINTS: ReadonlyArray<{
  name: string;
  run: () => Promise<
    | { ok: true; data: { message: string } }
    | { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } }
  >;
  /** The world an allowed press finds. */
  setup: () => void;
  /** What an allowed press changes, besides its one record. */
  changes: () => void;
  word: string;
  detail: Record<string, unknown>;
}> = [
  {
    name: 'pauseOrgApiKeyAction (pause one key)',
    run: () => pauseOrgApiKeyAction({ organizationId: ORG, keyId: KEY }),
    setup: () => {},
    changes: () => {
      // Through 0486's function only, naming the admin Auth verified; no table write.
      expect(writesOf('api_keys')).toEqual([]);
      expect(fnCalls).toEqual([
        {
          fn: 'admin_pause_api_key',
          args: { p_org: ORG, p_key: KEY, p_by: ADMIN, p_until: null },
        },
      ]);
    },
    word: 'api_key_paused',
    detail: {
      key_id: KEY,
      prefix: PREFIX,
      paused_at: '2026-11-29T10:00:00.4+00:00',
      paused_until: null,
      paused_by: ADMIN,
      expires_at: null,
    },
  },
  {
    name: 'releaseOrgApiKeyAction (release a key paused on its row)',
    run: () => releaseOrgApiKeyAction({ organizationId: ORG, keyId: KEY }),
    setup: () => {
      keyPausedAt = '2026-11-29T10:00:00.4+00:00';
    },
    changes: () => {
      expect(writesOf('api_keys')).toEqual([]);
      expect(fnCalls).toEqual([{ fn: 'admin_release_api_key', args: { p_org: ORG, p_key: KEY } }]);
    },
    word: 'api_key_released',
    detail: {
      key_id: KEY,
      prefix: PREFIX,
      paused_at: '2026-11-29T10:00:00.4+00:00',
      paused_until: null,
      paused_by: ADMIN,
      released_at: '2026-11-29T10:05:00+00:00',
      by: 'admin',
    },
  },
  {
    name: 'releaseOrgApiKeyAction (release a key paused the earlier way)',
    run: () => releaseOrgApiKeyAction({ organizationId: ORG, keyId: KEY }),
    setup: () => {
      keyExpiresAt = PAUSED_AT;
      records = [
        {
          action: 'api_key_paused',
          created_at: '2026-11-29T10:00:00.400Z',
          detail: {
            key_id: KEY,
            prefix: PREFIX,
            previous_expires_at: null,
            paused_at: PAUSED_AT,
          },
        },
      ];
    },
    changes: () => {
      const [w] = writesOf('api_keys');
      expect(w?.ops[0]).toEqual(['update', [{ expires_at: null }]]);
      expect(w?.ops).toContainEqual(['eq', ['expires_at', PAUSED_AT]]);
      expect(fnCalls).toEqual([]);
    },
    word: 'api_key_released',
    detail: { key_id: KEY, prefix: PREFIX, by: 'admin' },
  },
  {
    name: 'revokeOrgApiKeyAction (revoke one key)',
    run: () => revokeOrgApiKeyAction({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }),
    setup: () => {},
    changes: () => {
      const [w] = writesOf('api_keys');
      expect(w?.ops).toContainEqual(['is', ['revoked_at', null]]);
      expect(Object.keys(w?.ops[0]?.[1][0] as object)).toEqual(['revoked_at']);
    },
    word: 'api_key_revoked_by_platform',
    detail: { key_id: KEY, prefix: PREFIX },
  },
  {
    name: 'requireOrgAuthenticatorAction (require the authenticator for everyone)',
    run: () =>
      requireOrgAuthenticatorAction({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    setup: () => {},
    changes: () => {
      const [w] = writesOf('organizations');
      expect(w?.ops).toEqual([
        ['update', [{ mfa_policy: 'all_required' }]],
        ['eq', ['id', ORG]],
        ['eq', ['mfa_policy', 'admins_required']],
        ['select', ['id']],
      ]);
    },
    word: 'org_mfa_required',
    detail: {
      previous_policy: 'admins_required',
      press_id: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
    },
  },
  {
    name: 'restoreOrgAuthenticatorRuleAction (restore the rule)',
    run: () => restoreOrgAuthenticatorRuleAction({ organizationId: ORG }),
    setup: () => {
      policy = 'all_required';
      records = [
        {
          action: 'org_mfa_required',
          created_at: '2026-11-29T10:00:00.000Z',
          detail: { previous_policy: 'optional', press_id: '0f100000-0000-4000-8000-0000000000d1' },
        },
      ];
    },
    changes: () => {
      const [w] = writesOf('organizations');
      expect(w?.ops[0]).toEqual(['update', [{ mfa_policy: 'optional' }]]);
      expect(w?.ops).toContainEqual(['eq', ['mfa_policy', 'all_required']]);
    },
    word: 'org_mfa_requirement_restored',
    detail: { restored_policy: 'optional', press_id: '0f100000-0000-4000-8000-0000000000d1' },
  },
];

for (const entry of ENTRY_POINTS) {
  describe(`${entry.name} through the real checkPlatformAdmin({ requireStepUp: true })`, () => {
    it('the platform admin with a code entered a minute ago: done, and ONE record', async () => {
      entry.setup();
      await signIn('admin', 'aal2', 60);
      const res = await entry.run();
      expect(res.ok).toBe(true);
      // The real gate asked Auth who this is, and read the bridge record.
      expect(server.calls['/user']).toBeGreaterThan(0);
      expect(calls.some((c) => c.table === 'passkey_bridges')).toBe(true);
      entry.changes();
      expect(auditRows()).toEqual([
        {
          actor_user_id: ADMIN,
          actor_email: ADMIN_EMAIL,
          action: entry.word,
          target_organization_id: ORG,
          target_user_id: null,
          detail: entry.detail,
        },
      ]);
      // No row of the automatic response record, nothing in the organization's own log.
      expect(calls.some((c) => c.table === 'platform_auto_responses')).toBe(false);
      expect(calls.some((c) => c.table === 'audit_logs' && has(c, 'insert'))).toBe(false);
    });

    it('the admin whose code is 20 minutes old: the step-up answer; nothing read or written', async () => {
      entry.setup();
      await signIn('admin', 'aal2', 20 * 60);
      const res = await entry.run();
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.details).toMatchObject({ reason: 'aal2_required' });
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it('the allowlisted admin on a session that has not entered its code (aal1): the step-up answer; nothing read or written', async () => {
      entry.setup();
      await signIn('admin', 'aal1');
      const res = await entry.run();
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.details).toMatchObject({ reason: 'aal2_required' });
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it('a signed-in member who is not on the allowlist, with a fresh code: refused; nothing read or written', async () => {
      entry.setup();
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
      entry.setup();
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
      entry.setup();
      await expect(entry.run()).rejects.toThrow('REDIRECT:/signin');
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      expect(server.calls['/user'] ?? 0).toBe(0);
    });
  });
}
