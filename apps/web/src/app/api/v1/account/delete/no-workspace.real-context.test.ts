// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B157: the phone's account deletion through the REAL withApiContext, for an
 * account with no accepted membership (invited and never accepted, or removed
 * from its last organization).
 *
 * withApiContext answers such an account null, so both routes answered 401
 * and the account could not delete itself from the phone, while the website
 * lets it through /onboarding. Now the two deletion routes, and only they,
 * serve the verified account with no organization; everything else that
 * refuses a request still refuses it (a bad token, a disabled account, a
 * session that owes its authenticator code, a missing or wrong password or
 * code, the attempt limit), and an account that has a membership is served
 * exactly as before.
 *
 * Faked: the Supabase clients (the bearer token's user, the one-round-trip
 * context read, the table reads), the service client, the limits, the
 * password check and the emails. Made-up people and organizations only.
 */

const refs = vi.hoisted(() => ({
  /** getUser(): the token's user, or an error (a bad token). */
  tokenGood: true,
  factors: [] as Array<{ status: string }>,
  /** The account's accepted memberships (organization ids). */
  memberships: [] as string[],
  disabled: false,
  /** get_request_context() fails, so the legacy reads answer. */
  bundleFails: false,
  /** The "any accepted membership" read finds one the context read did not (a join meanwhile). */
  joinedMeanwhile: false,
  /** The "any accepted membership" read does not answer. */
  anyReadFails: false,
  /** The factors the service client reads by id, when they differ from the token's user's (added meanwhile). */
  lateFactors: null as Array<{ status: string }> | null,
  /** Membership reads made with the user's client, by their select list. */
  memberReads: [] as string[],
  /** Limit keys the fake limiter refuses. */
  refusedKeys: new Set<string>(),
  passwordOk: true,
  sentText: [] as string[],
}));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/env')>();
  return { env: { ...actual.env, SUPABASE_SERVICE_ROLE_KEY: 'example-service-key-for-tests' } };
});
vi.mock('@supabase/supabase-js', () => ({ createClient: () => userClient() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => userClient() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async (key: string) => ({
    allowed: !refs.refusedKeys.has(key),
    count: 1,
    resetAt: Date.now() + 60_000,
  })),
}));
vi.mock('@/lib/auth/verify-password', () => ({
  verifyPasswordSideChannel: vi.fn(async () =>
    refs.passwordOk
      ? { ok: true }
      : { ok: false, reason: 'invalid_password', message: 'Invalid login credentials' },
  ),
}));
vi.mock('@/lib/email/resend', () => ({
  sendEmail: vi.fn(async (m: { text: string }) => {
    refs.sentText.push(m.text);
    return { ok: true, id: 'msg' };
  }),
}));
vi.mock('@/server/services/audit', () => ({
  audit: vi.fn(async () => undefined),
  insertAuditRowReported: vi.fn(async () => true),
}));
// The cookie session's verified claims (a web session at aal1).
vi.mock('@/lib/auth/verified-claims', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/verified-claims')>()),
  readVerifiedSessionClaimsOf: async () => ({ aal: 'aal1' }),
}));
vi.mock('@/lib/auth/platform-admin', () => ({ isPlatformAdmin: () => false }));
vi.mock('@/server/services/platform/sessions', () => ({
  revokeAllSessionsForUser: vi.fn(async () => ({ ok: true, sessionIds: [] })),
}));

const deleteUser = vi.fn(async (_id: string) => ({ error: null }));
vi.mock('@/lib/supabase/admin', () => {
  // Reads of what the deletion leaves for review: nothing found.
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'in', 'is', 'not', 'limit', 'order']) {
    chain[m] = () => chain;
  }
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.then = (res: (v: unknown) => unknown) => res({ data: [], error: null, count: 0 });
  return {
    createAdminClient: () => ({
      from: () => chain,
      // account_deletion_check (0388): deletable.
      rpc: async () => ({ data: { deletable: true }, error: null }),
      storage: {
        from: () => ({
          list: async () => ({ data: [], error: null }),
          remove: async () => ({ data: [], error: null }),
        }),
      },
      auth: {
        admin: {
          deleteUser: (id: string) => deleteUser(id),
          getUserById: async (id: string) => ({
            data: { user: { id, email: 'person@example.test' } },
            error: null,
          }),
          mfa: {
            listFactors: async () => ({
              data: { factors: refs.lateFactors ?? refs.factors },
              error: null,
            }),
          },
        },
      },
    }),
  };
});

import { accountContextWithoutMembership, withApiContext } from '@/lib/auth/api-context';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { insertAuditRowReported } from '@/server/services/audit';
import { accountDeleteRateKey } from '@/server/lib/account-deletion';

import { POST as codePOST } from './code/route';
import { POST as deletePOST } from './route';

const USER = '77777777-7777-4777-8777-777777777777';
const ORG = 'cccccccc-3333-4333-8333-333333333333';
const OTHER_ORG = 'dddddddd-4444-4444-8444-444444444444';

function organization(id: string) {
  return {
    id,
    name: 'Example Org',
    logo_url: null,
    terminology: null,
    mfa_policy: 'optional',
    timezone: null,
    nav_overrides: null,
    dashboard_layout: null,
    order_status_config: null,
    all_modules_comp: false,
    order_catalog_last_hide_at: null,
  };
}

/** get_request_context(): the account and its accepted memberships. */
function requestContext() {
  return {
    user_id: USER,
    profile: {
      id: USER,
      email: 'person@example.test',
      full_name: null,
      avatar_url: null,
      default_organization_id: null,
      disabled_at: refs.disabled ? '2026-01-01T00:00:00Z' : null,
    },
    memberships: refs.memberships.map((id) => ({
      organization_id: id,
      role: 'staff',
      organization: organization(id),
      role_overrides: [],
      user_overrides: [],
      enabled_modules: [],
    })),
  };
}

type Filter = [string, ...unknown[]];

/** One table read of the user's client, answered from `refs`. */
function answer(table: string, filters: Filter[]): Record<string, unknown> {
  const selected = String(filters.find((f) => f[0] === 'select')?.[1] ?? '');
  const single = filters.some((f) => f[0] === 'maybeSingle');
  if (table === 'user_profiles') {
    // The account status (maybeSingle), or the default organization (a list).
    if (single)
      return { data: { disabled_at: refs.disabled ? '2026-01-01T00:00:00Z' : null }, error: null };
    return { data: [{ default_organization_id: null }], error: null, status: 200 };
  }
  if (table === 'organization_members') {
    // The sole-owner read: this account owns nothing.
    if (filters.some((f) => f[0] === 'eq' && f[1] === 'role')) {
      return { data: [], error: null, status: 200 };
    }
    refs.memberReads.push(selected);
    if (refs.anyReadFails && selected === 'organization_id') {
      return { data: null, error: { code: '57014' }, status: 500 };
    }
    const named = filters.find((f) => f[0] === 'eq' && f[1] === 'organization_id')?.[2];
    const held =
      refs.joinedMeanwhile && selected === 'organization_id' ? [OTHER_ORG] : refs.memberships;
    const rows = held
      .filter((id) => named === undefined || id === named)
      .map((id) => ({ organization_id: id, role: 'staff' }));
    return { data: rows.slice(0, 1), error: null, status: 200 };
  }
  if (table === 'organizations') return { data: [], error: null, status: 200 };
  throw new Error(`unexpected table read: ${table}`);
}

function query(table: string) {
  const filters: Filter[] = [];
  const builder: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'then') {
          return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
            try {
              return Promise.resolve(answer(table, filters)).then(res, rej);
            } catch (e) {
              return Promise.reject(e).then(res, rej);
            }
          };
        }
        return (...args: unknown[]) => {
          filters.push([String(prop), ...args]);
          return builder;
        };
      },
    },
  );
  return builder;
}

function userClient() {
  return {
    from: (table: string) => query(table),
    rpc: async (name: string) => {
      if (name !== 'get_request_context') return { data: null, error: { code: 'unexpected' } };
      if (refs.bundleFails) return { data: null, error: { code: 'PGRST202' } };
      return { data: requestContext(), error: null };
    },
    auth: {
      getUser: async () =>
        refs.tokenGood
          ? { data: { user: { id: USER, factors: refs.factors } }, error: null }
          : {
              data: { user: null },
              error: { status: 403, code: 'bad_jwt', message: 'invalid JWT' },
            },
    },
  };
}

/** The phone's access token: unsigned, read through the fakes above. */
function token(aal: 'aal1' | 'aal2' = 'aal1'): string {
  const seg = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${seg({ alg: 'none', typ: 'JWT' })}.${seg({ sub: USER, aal })}.`;
}

type Ask = { aal?: 'aal1' | 'aal2'; org?: string; cookie?: true };

/** The phone's bearer token, or (cookie) a web session sent from a page of this origin. */
function headers(opts: Ask): Record<string, string> {
  return {
    ...(opts.cookie
      ? {
          cookie: 'sb-db-auth-token=example-session',
          origin: 'https://app.example.test',
          'sec-fetch-site': 'same-origin',
        }
      : { authorization: `Bearer ${token(opts.aal)}` }),
    'content-type': 'application/json',
    ...(opts.org ? { 'x-organization-id': opts.org } : {}),
  };
}

function askDelete(body: Record<string, string>, opts: Ask = {}) {
  return deletePOST(
    new NextRequest('https://app.example.test/api/v1/account/delete', {
      method: 'POST',
      headers: headers(opts),
      body: JSON.stringify(body),
    }),
  );
}

function askCode(opts: Ask = {}) {
  return codePOST(
    new NextRequest('https://app.example.test/api/v1/account/delete/code', {
      method: 'POST',
      headers: headers(opts),
    }),
  );
}

const PASSWORD = 'test-only-password';

beforeEach(() => {
  vi.clearAllMocks();
  refs.tokenGood = true;
  refs.factors = [];
  refs.memberships = [];
  refs.disabled = false;
  refs.bundleFails = false;
  refs.joinedMeanwhile = false;
  refs.anyReadFails = false;
  refs.lateFactors = null;
  refs.memberReads = [];
  refs.refusedKeys = new Set();
  refs.passwordOk = true;
  refs.sentText = [];
  deleteUser.mockImplementation(async () => ({ error: null }));
});

describe('an account with no accepted membership deletes itself from the phone (B157)', () => {
  it('with its password: deleted, the audit row filed under no organization', async () => {
    const res = await askDelete({ confirm: 'DELETE', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(deleteUser).toHaveBeenCalledWith(USER);
    expect(insertAuditRowReported).toHaveBeenCalledWith(
      expect.objectContaining({
        organization_id: null,
        user_id: null,
        event: 'user.deactivated',
        metadata: expect.objectContaining({ entity_id: USER, reason: 'self_deletion_mobile' }),
      }),
    );
  });

  it('still naming the organization it was removed from in X-Organization-Id: deleted', async () => {
    const res = await askDelete({ confirm: 'DELETE', password: PASSWORD }, { org: ORG });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });

  it('through the legacy reads (the context read failed): deleted', async () => {
    refs.bundleFails = true;
    const res = await askDelete({ confirm: 'DELETE', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });

  it('the emailed code: sent, and with it the account is deleted', async () => {
    const sent = await askCode();
    expect(sent.status).toBe(200);
    const { challenge } = (await sent.json()) as { challenge: string };
    const code = (refs.sentText[0] ?? '').match(/\n([0-9]{6})\n/)?.[1];
    expect(code).toMatch(/^[0-9]{6}$/);
    const res = await askDelete({ confirm: 'DELETE', code: code!, challenge });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });

  it("the typed word alone, with no authenticator (the installed phone's Settings): deleted, recorded as unconfirmed", async () => {
    const res = await askDelete({ confirm: 'DELETE' });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
    expect(insertAuditRowReported).toHaveBeenCalledWith(
      expect.objectContaining({
        organization_id: null,
        metadata: expect.objectContaining({ confirmed_by: 'none' }),
      }),
    );
  });

  it('an authenticator at aal2, the typed word alone: deleted', async () => {
    refs.factors = [{ status: 'verified' }];
    const res = await askDelete({ confirm: 'DELETE' }, { aal: 'aal2' });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });
});

describe('every other refusal still refuses an account with no membership', () => {
  it('a token the auth server refuses: 401 from both routes, nothing sent or deleted', async () => {
    refs.tokenGood = false;
    expect((await askDelete({ confirm: 'DELETE', password: PASSWORD })).status).toBe(401);
    expect((await askCode()).status).toBe(401);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(refs.sentText).toEqual([]);
  });

  it('a disabled account: 401 account_disabled from both routes, through the context read and the legacy reads', async () => {
    refs.disabled = true;
    for (const bundleFails of [false, true]) {
      refs.bundleFails = bundleFails;
      const res = await askDelete({ confirm: 'DELETE', password: PASSWORD });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthenticated', reason: 'account_disabled' });
      const code = await askCode();
      expect(code.status).toBe(401);
      expect(await code.json()).toEqual({ error: 'unauthenticated', reason: 'account_disabled' });
    }
    expect(deleteUser).not.toHaveBeenCalled();
    expect(refs.sentText).toEqual([]);
  });

  it('an authenticator whose code the session still owes (aal1): 401, nothing sent or deleted', async () => {
    refs.factors = [{ status: 'verified' }];
    expect(
      (await askDelete({ confirm: 'DELETE', password: PASSWORD }, { aal: 'aal1' })).status,
    ).toBe(401);
    expect((await askCode({ aal: 'aal1' })).status).toBe(401);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(refs.sentText).toEqual([]);
  });

  it('the typed word alone, and an authenticator the last check finds (added meanwhile): 403, nothing deleted', async () => {
    refs.lateFactors = [{ status: 'verified' }];
    const res = await askDelete({ confirm: 'DELETE' });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('aal2_required');
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('a wrong password: 403 password_incorrect, nothing deleted', async () => {
    refs.passwordOk = false;
    const res = await askDelete({ confirm: 'DELETE', password: PASSWORD });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('password_incorrect');
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('a wrong code: 403 code_incorrect, nothing deleted', async () => {
    const sent = await askCode();
    const { challenge } = (await sent.json()) as { challenge: string };
    const code = (refs.sentText[0] ?? '').match(/\n([0-9]{6})\n/)?.[1] ?? '000000';
    const wrong = code === '123456' ? '654321' : '123456';
    const res = await askDelete({ confirm: 'DELETE', code: wrong, challenge });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('code_incorrect');
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('past the attempt limit: 429, nothing deleted', async () => {
    refs.refusedKeys.add(accountDeleteRateKey(USER));
    const res = await askDelete({ confirm: 'DELETE', password: PASSWORD });
    expect(res.status).toBe(429);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('past the code-send limit: 429, nothing sent', async () => {
    refs.refusedKeys.add(`account-delete-code-send:${USER}`);
    const res = await askCode();
    expect(res.status).toBe(429);
    expect(refs.sentText).toEqual([]);
  });

  it('a membership the last read finds (joined meanwhile): 401 as before, nothing sent or deleted', async () => {
    refs.joinedMeanwhile = true;
    expect((await askDelete({ confirm: 'DELETE', password: PASSWORD })).status).toBe(401);
    expect((await askCode()).status).toBe(401);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(refs.sentText).toEqual([]);
  });
});

describe('an account with a membership is served exactly as before', () => {
  it('deleted in its organization: the audit row filed under it, no extra membership read', async () => {
    refs.memberships = [ORG];
    const res = await askDelete({ confirm: 'DELETE', password: PASSWORD }, { org: ORG });
    expect(res.status).toBe(200);
    expect(insertAuditRowReported).toHaveBeenCalledWith(
      expect.objectContaining({ organization_id: ORG, event: 'user.deactivated' }),
    );
    expect(refs.memberReads).toEqual([]);
  });

  it('the typed word alone under an optional policy: deleted, as installed phones expect', async () => {
    refs.memberships = [ORG];
    const res = await askDelete({ confirm: 'DELETE' }, { org: ORG });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });

  it('naming an organization it is not in, while a member of another: 401 as before, nothing deleted', async () => {
    refs.memberships = [OTHER_ORG];
    for (const bundleFails of [false, true]) {
      refs.bundleFails = bundleFails;
      expect(
        (await askDelete({ confirm: 'DELETE', password: PASSWORD }, { org: ORG })).status,
      ).toBe(401);
      expect((await askCode({ org: ORG })).status).toBe(401);
    }
    expect(deleteUser).not.toHaveBeenCalled();
    expect(refs.sentText).toEqual([]);
  });
});

describe('withApiContext itself is unchanged; the account context is only for the request it judged', () => {
  const request = (h: Record<string, string> = headers({})) =>
    new Request('https://app.example.test/api/v1/anything', { method: 'POST', headers: h });

  it('withApiContext still answers null for an account with no membership (every other route keeps its 401)', async () => {
    expect(await withApiContext(request())).toBeNull();
    refs.bundleFails = true;
    expect(await withApiContext(request())).toBeNull();
  });

  it('a request withApiContext never judged gets nothing, and no read is made', async () => {
    expect(await accountContextWithoutMembership(request())).toBeNull();
    expect(refs.memberReads).toEqual([]);
  });

  it('the account context: no organization, no authenticator required of an account with none, the verified user and its client', async () => {
    const req = request();
    expect(await withApiContext(req)).toBeNull();
    const ctx = await accountContextWithoutMembership(req);
    expect(ctx).toMatchObject({
      organizationId: null,
      userId: USER,
      mfaRequired: false,
      mfaSatisfied: true,
      mfaEnrolled: false,
    });
    expect(ctx?.supabase).toBeTruthy();
    // Used once per judgment.
    expect(await accountContextWithoutMembership(req)).toBeNull();
  });

  it('an authenticator at aal2: required and satisfied; at aal1 withApiContext refused it before', async () => {
    refs.factors = [{ status: 'verified' }];
    const req = request(headers({ aal: 'aal2' }));
    expect(await withApiContext(req)).toBeNull();
    expect(await accountContextWithoutMembership(req)).toMatchObject({
      mfaRequired: true,
      mfaSatisfied: true,
      mfaEnrolled: true,
    });
  });

  it('a later judgment of the same request that refuses for another reason leaves nothing behind', async () => {
    const req = request();
    expect(await withApiContext(req)).toBeNull();
    refs.tokenGood = false;
    expect(await withApiContext(req)).toBeNull();
    expect(await accountContextWithoutMembership(req)).toBeNull();
  });

  it('a membership read that does not answer is the retryable refusal, never an account context', async () => {
    refs.anyReadFails = true;
    const req = request();
    expect(await withApiContext(req)).toBeNull();
    await expect(accountContextWithoutMembership(req)).rejects.toBeInstanceOf(
      MembershipUnavailableError,
    );
  });
});

describe('only the two deletion routes use the account context', () => {
  it('no other source file names accountContextWithoutMembership', () => {
    const src = path.resolve(__dirname, '../../../../..');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name !== 'node_modules') walk(full);
        } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
          if (readFileSync(full, 'utf8').includes('accountContextWithoutMembership')) {
            found.push(path.relative(src, full).split(path.sep).join('/'));
          }
        }
      }
    };
    walk(src);
    expect(found.sort()).toEqual([
      'app/api/v1/account/delete/code/route.ts',
      'app/api/v1/account/delete/route.ts',
      'lib/auth/api-context.ts',
    ]);
  });
});

describe('a web session (cookie) with no organization confirms as the web dialog requires (review S1)', () => {
  it('the typed word alone: 403 credential_required, the answer the route gives when a password or code is needed; nothing deleted', async () => {
    const res = await askDelete({ confirm: 'DELETE' }, { cookie: true });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('credential_required');
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('with the correct password: deleted', async () => {
    const res = await askDelete({ confirm: 'DELETE', password: PASSWORD }, { cookie: true });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });

  it('with the emailed code: deleted', async () => {
    const sent = await askCode({ cookie: true });
    expect(sent.status).toBe(200);
    const { challenge } = (await sent.json()) as { challenge: string };
    const code = (refs.sentText[0] ?? '').match(/\n([0-9]{6})\n/)?.[1];
    expect(code).toMatch(/^[0-9]{6}$/);
    const res = await askDelete({ confirm: 'DELETE', code: code!, challenge }, { cookie: true });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });

  it('the phone (bearer) with the typed word alone: still deleted', async () => {
    const res = await askDelete({ confirm: 'DELETE' });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });

  it('a member on a web session under an optional policy: the typed word alone deletes, as on main', async () => {
    refs.memberships = [ORG];
    const res = await askDelete({ confirm: 'DELETE' }, { cookie: true, org: ORG });
    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledWith(USER);
  });
});

describe('the "any membership" read failing inside the routes (review N1)', () => {
  it('the delete route answers its retryable 503 check_failed, nothing deleted', async () => {
    refs.anyReadFails = true;
    const res = await askDelete({ confirm: 'DELETE', password: PASSWORD });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('check_failed');
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('the code route answers its retryable 503 send_failed, nothing sent', async () => {
    refs.anyReadFails = true;
    const res = await askCode();
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('send_failed');
    expect(refs.sentText).toEqual([]);
  });
});

describe('the log line for a typed word alone counts the no-organization case apart (review N2)', () => {
  it("answer 'no_organization', via bearer", async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await askDelete({ confirm: 'DELETE' });
      const line = info.mock.calls.find((c) => String(c[0]).startsWith('[v1/account/delete]'));
      expect(line?.[1]).toEqual({ via: 'bearer', answer: 'no_organization' });
    } finally {
      info.mockRestore();
    }
  });

  it("a member keeps 'policy_optional'", async () => {
    refs.memberships = [ORG];
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await askDelete({ confirm: 'DELETE' }, { org: ORG });
      const line = info.mock.calls.find((c) => String(c[0]).startsWith('[v1/account/delete]'));
      expect(line?.[1]).toEqual({ via: 'bearer', answer: 'policy_optional' });
    } finally {
      info.mockRestore();
    }
  });
});
