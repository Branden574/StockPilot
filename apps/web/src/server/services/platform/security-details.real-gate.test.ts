// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's security details (S5-R2a, T1) through the REAL gate, at
 * every entry point: the two views the section runs (readMemberSecurityView,
 * readOrganizationSecurityView: the lookup, the viewed_org row, the blocks)
 * and the four reads they are made of, each of which asks
 * checkPlatformConsoleRead() itself. Here that is the real function in
 * lib/auth/platform-admin, with the real cookie client, the real verified
 * claims and the real platform audit recorder. Only the outside is faked, at
 * the lowest level the console-read test fakes it: the Auth server (the
 * fixture's ES256 keys), the cookie jar, the allowlist (the env), the session
 * the proxy would have loaded, and the service client (whose every query is
 * recorded).
 *
 * Allowed: the allowlisted admin at aal2 (a view writes ONE viewed_org row; a
 * read on its own writes nothing). Refused, with the service client never
 * made and nothing written: signed out, a signed-in member who is not on the
 * allowlist (at aal2 too), and the allowlisted admin on a session that has
 * not entered its code (aal1). An earlier release shipped a route that
 * refused its real user because every test replaced the gate; these cases
 * keep it real. Made-up people only.
 */

const ADMIN_EMAIL = 'console-admin@example.test';
const ADMIN = '0c000000-0000-4000-8000-0000000000ad';
const STAFF_EMAIL = 'staff-member@example.test';
const STAFF = '0c000000-0000-4000-8000-0000000000b2';
const ORG = '0c000000-0000-4000-8000-000000000001';
const TARGET = '0c000000-0000-4000-8000-0000000000c3';

type Answer = { data: unknown; error: unknown; count?: number | null };
interface Query {
  table: string;
  ops: Array<[string, unknown[]]>;
}

const h = vi.hoisted(() => ({
  session: 'none' as 'none' | 'admin' | 'staff',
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
// The session the proxy loads for a /platform request (the console-read
// test's seam): who the request's identity header names, or nobody.
vi.mock('@/lib/auth/session', () => {
  const sessionOf = () =>
    h.session === 'admin'
      ? {
          userId: ADMIN,
          email: ADMIN_EMAIL,
          fullName: null,
          avatarUrl: null,
          defaultOrganizationId: null,
        }
      : h.session === 'staff'
        ? {
            userId: STAFF,
            email: STAFF_EMAIL,
            fullName: null,
            avatarUrl: null,
            defaultOrganizationId: null,
          }
        : null;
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
  readMemberSecurityView,
  readOrganizationSecurityView,
} from '@/components/platform/platform-security-details-section';

import { findSecurityDetailsMember, readMemberSecurityBlocks } from './member-security';
import { findSecurityDetailsOrganization, readOrganizationSecurityBlocks } from './org-security';

let projectKey: SigningKey;
let server: FakeAuthServer;
let queries: Query[] = [];
/** The database functions called (the sessions block's admin_list_user_sessions). */
let rpcCalls: string[] = [];
const listFactors = vi.fn(async (_p: { userId: string }) => ({
  data: {
    factors: [
      {
        factor_type: 'totp',
        friendly_name: 'Phone',
        status: 'verified',
        created_at: '2026-10-01T10:00:00Z',
      },
    ],
  },
  error: null,
}));

const ANSWERS: Record<string, (q: Query) => Answer> = {
  passkey_bridges: () => ({ data: null, error: null }),
  // The viewed_org insert; the key pauses' and the rule raises' reads (none).
  platform_admin_audit: (q) =>
    q.ops.some(([m]) => m === 'insert') ? { data: null, error: null } : { data: [], error: null },
  organizations: () => ({
    data: { id: ORG, name: 'Example Learning Co', mfa_policy: 'optional' },
    error: null,
  }),
  organization_members: (q) =>
    q.ops.some(([m]) => m === 'maybeSingle')
      ? {
          data: {
            role: 'staff',
            user_profiles: {
              full_name: 'Riley Example',
              email: 'riley@example.test',
              disabled_at: null,
            },
          },
          error: null,
        }
      : { data: [{ user_id: TARGET }], error: null },
  mfa_recovery_codes: () => ({ data: null, error: null, count: 10 }),
};

/** A service client whose every query is recorded and answered by its table. */
function fakeAdmin() {
  return {
    from(table: string) {
      const q: Query = { table, ops: [] };
      queries.push(q);
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') {
              return (res: (v: Answer) => unknown, rej: (e: unknown) => unknown) =>
                Promise.resolve()
                  .then(() => (ANSWERS[table] ?? (() => ({ data: [], error: null })))(q))
                  .then(res, rej);
            }
            return (...args: unknown[]) => {
              q.ops.push([String(prop), args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
    rpc: async (fn: string, _args: unknown) => {
      rpcCalls.push(fn);
      return { data: [], error: null };
    },
    auth: { admin: { mfa: { listFactors } } },
  };
}

beforeAll(async () => {
  projectKey = await makeSigningKey('project-kid-1');
});

beforeEach(() => {
  jar = new Map();
  queries = [];
  rpcCalls = [];
  h.session = 'none';
  h.createAdmin.mockReset();
  h.createAdmin.mockImplementation(() => fakeAdmin());
  h.reportError.mockClear();
  listFactors.mockClear();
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

/** Sign the jar in as `sub` with `email` at `aal`; the proxy's session names the same person. */
async function signIn(who: 'admin' | 'staff', aal: 'aal1' | 'aal2') {
  const claims = sessionClaims({
    sub: who === 'admin' ? ADMIN : STAFF,
    email: who === 'admin' ? ADMIN_EMAIL : STAFF_EMAIL,
    aal,
    ...(aal === 'aal2' ? { totpAgeSeconds: 6 * 60 * 60 } : {}),
  });
  jar = sessionCookies(await signAccessToken(projectKey, claims), claims);
  h.session = who;
}

const tables = () => queries.map((q) => q.table);
const auditInserts = () =>
  queries.filter((q) => q.table === 'platform_admin_audit' && q.ops.some(([m]) => m === 'insert'));

const ENTRY_POINTS: ReadonlyArray<{
  name: string;
  run: () => Promise<{ state: string }>;
  allowed: string;
  reads: readonly string[];
  /** viewed_org rows an allowed call writes. */
  writes: 0 | 1;
  factors: boolean;
}> = [
  {
    name: 'readMemberSecurityView',
    run: () => readMemberSecurityView({ organizationId: ORG, userId: TARGET }),
    allowed: 'read',
    reads: [
      'organizations',
      'organization_members',
      'member_passkeys',
      'mfa_recovery_codes',
      'sign_in_alerts',
    ],
    writes: 1,
    factors: true,
  },
  {
    name: 'readOrganizationSecurityView',
    run: () => readOrganizationSecurityView({ organizationId: ORG }),
    allowed: 'read',
    reads: ['organizations', 'api_keys', 'audit_logs', 'sign_in_alerts', 'platform_admin_audit'],
    writes: 1,
    factors: false,
  },
  {
    name: 'findSecurityDetailsMember',
    run: () => findSecurityDetailsMember({ organizationId: ORG, userId: TARGET }),
    allowed: 'found',
    reads: ['organizations', 'organization_members'],
    writes: 0,
    factors: false,
  },
  {
    name: 'readMemberSecurityBlocks',
    run: () => readMemberSecurityBlocks({ userId: TARGET }),
    allowed: 'blocks',
    reads: ['member_passkeys', 'mfa_recovery_codes', 'sign_in_alerts'],
    writes: 0,
    factors: true,
  },
  {
    name: 'findSecurityDetailsOrganization',
    run: () => findSecurityDetailsOrganization({ organizationId: ORG }),
    allowed: 'found',
    reads: ['organizations'],
    writes: 0,
    factors: false,
  },
  {
    name: 'readOrganizationSecurityBlocks',
    run: () => readOrganizationSecurityBlocks({ organizationId: ORG }),
    allowed: 'blocks',
    // The organization row again for its authenticator rule, and the
    // platform's own pause and raise records (S5-R2b part 2).
    reads: ['api_keys', 'audit_logs', 'sign_in_alerts', 'organizations', 'platform_admin_audit'],
    writes: 0,
    factors: false,
  },
];

for (const entry of ENTRY_POINTS) {
  describe(`${entry.name} through the real checkPlatformConsoleRead()`, () => {
    it(`the platform admin at aal2 is served, and ${entry.writes === 1 ? 'ONE viewed_org row is written' : 'nothing is written'}`, async () => {
      await signIn('admin', 'aal2');
      const answer = await entry.run();
      expect(answer.state).toBe(entry.allowed);
      // The real gate asked Auth who this is.
      expect(server.calls['/user']).toBeGreaterThan(0);
      // The gate's own bridge read, then this call's.
      expect(tables()).toContain('passkey_bridges');
      for (const table of entry.reads) expect(tables()).toContain(table);
      const inserts = auditInserts();
      expect(inserts).toHaveLength(entry.writes);
      for (const q of queries) {
        if (q.table === 'platform_admin_audit') continue;
        for (const [m] of q.ops) expect(['insert', 'update', 'delete', 'upsert']).not.toContain(m);
      }
      if (entry.writes === 1) {
        const row = inserts[0]?.ops.find(([m]) => m === 'insert')?.[1][0] as Record<
          string,
          unknown
        >;
        expect(row).toMatchObject({
          actor_user_id: ADMIN,
          actor_email: ADMIN_EMAIL,
          action: 'viewed_org',
          target_organization_id: ORG,
        });
        expect(row.target_user_id ?? null).toBe(
          entry.name === 'readMemberSecurityView' ? TARGET : null,
        );
      }
      if (entry.factors) expect(listFactors).toHaveBeenCalledWith({ userId: TARGET });
      // Every block of an organization's view answered (the key pauses and the rule too).
      if (entry.name.includes('Organization') && answer.state !== 'found') {
        const blocks = answer as unknown as {
          apiKeys: { state: string; pauseRecords?: string };
          authenticatorRule: { state: string };
        };
        expect(blocks.apiKeys).toMatchObject({ state: 'ok', pauseRecords: 'read' });
        expect(blocks.authenticatorRule.state).toBe('ok');
      }
      // The member's sessions block: the one database function, a read.
      expect(rpcCalls).toEqual(entry.factors ? ['admin_list_user_sessions'] : []);
    });

    it('a signed-in member who is not on the allowlist is refused, at aal2 too: no service client, nothing written', async () => {
      await signIn('staff', 'aal2');
      await expect(entry.run()).resolves.toEqual({ state: 'refused' });
      // Refused by the allowlist on the email Auth verified, not by a stub.
      expect(server.calls['/user']).toBeGreaterThan(0);
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(queries).toEqual([]);
      expect(listFactors).not.toHaveBeenCalled();
      expect(rpcCalls).toEqual([]);
    });

    it('signed out is refused: no service client, nothing written, nothing asked of Auth', async () => {
      await expect(entry.run()).resolves.toEqual({ state: 'refused' });
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(queries).toEqual([]);
      expect(server.calls['/user'] ?? 0).toBe(0);
      expect(rpcCalls).toEqual([]);
    });

    it('the allowlisted admin on a session that has not entered its code (aal1) is refused: nothing read or written', async () => {
      await signIn('admin', 'aal1');
      await expect(entry.run()).resolves.toEqual({ state: 'refused' });
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(queries).toEqual([]);
      expect(rpcCalls).toEqual([]);
    });
  });
}
