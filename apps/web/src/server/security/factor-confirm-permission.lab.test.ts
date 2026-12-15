/**
 * LAB RUN against a real local Supabase stack that holds migrations 0637 and
 * 0638. Skipped unless FACTOR_CONFIRM_LAB_ENV names a file with API_URL,
 * ANON_KEY and SERVICE_ROLE_KEY lines of a LOCAL stack (never production).
 * Drives the real module, the set-up action, real PostgREST and real Auth.
 * Made-up accounts only. Writes what it saw to FACTOR_CONFIRM_LAB_OUT. The lab
 * database container is FACTOR_CONFIRM_LAB_DB (for psql).
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { totpCodeFromBase32 } from '@/lib/auth/totp';

const LAB = process.env.FACTOR_CONFIRM_LAB_ENV;
const OUT = process.env.FACTOR_CONFIRM_LAB_OUT ?? '/dev/null';
const DB = process.env.FACTOR_CONFIRM_LAB_DB ?? '';

const labEnv: Record<string, string> = {};
if (LAB) {
  for (const line of readFileSync(LAB, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)="?([^"]*)"?$/);
    if (m) labEnv[m[1]!] = m[2]!;
  }
}

const h = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  userId: '',
  userClient: null as unknown,
  /** Runs just before the real verify of the set-up action (the lab's hook). */
  beforeVerify: null as null | (() => void),
  verifyCalls: 0,
  reports: [] as Array<{ tag: string; level?: string; extra?: unknown }>,
}));

vi.mock('@/lib/env', () => ({
  get env() {
    return h.env;
  },
}));
vi.mock('@/lib/error-reporter', () => ({
  reportError: async (_e: unknown, c: { tag: string; level?: string; extra?: unknown }) => {
    h.reports.push({ tag: c.tag, level: c.level, extra: c.extra });
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, count: 1, resetAt: Date.now() + 1000 }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined, updateTag: () => undefined }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/server/services/audit', () => ({ audit: async () => undefined }));
vi.mock('@/server/services/auth-audit', () => ({ emitAuthAudit: async () => true }));
vi.mock('@/lib/auth/session', () => ({
  requireSession: async () => ({
    userId: h.userId,
    email: 'lab-user@example.test',
    fullName: null,
    avatarUrl: null,
    defaultOrganizationId: null,
  }),
  requireOrgContext: async () => ({}),
}));
vi.mock('@/lib/auth/verify-password', () => ({
  verifyPasswordSideChannel: async () => ({ ok: true }),
}));
vi.mock('@/lib/auth/verified-claims', () => ({
  readVerifiedSessionClaims: async () => ({
    userId: h.userId,
    sessionId: 'lab-session',
    aal: 'aal1',
    amr: [],
  }),
}));
vi.mock('@/server/security/passkeys', () => ({
  passkeyStepFor: async () => 'none',
  servingPasskeyIds: async () => [],
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => {
    const real = h.userClient as SupabaseClient;
    // The action's own client, with the verify call counted and hookable.
    return {
      auth: new Proxy(real.auth, {
        get(target, prop, receiver) {
          if (prop === 'mfa') {
            return new Proxy(target.mfa, {
              get(mfa, name, r) {
                if (name === 'verify') {
                  return async (args: Parameters<typeof mfa.verify>[0]) => {
                    h.verifyCalls += 1;
                    h.beforeVerify?.();
                    return mfa.verify(args);
                  };
                }
                return Reflect.get(mfa, name, r);
              },
            });
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    };
  },
}));
vi.mock('@/lib/supabase/admin', async () => {
  const { createClient: make } = await import('@supabase/supabase-js');
  return {
    createAdminClient: () =>
      make(h.env.NEXT_PUBLIC_SUPABASE_URL!, h.env.SUPABASE_SERVICE_ROLE_KEY!, {
        auth: { autoRefreshToken: false, persistSession: false },
      }),
  };
});

const say = (line: string) => appendFileSync(OUT, `${line}\n`);
const psql = (sql: string, user = 'postgres') =>
  execFileSync('docker', ['exec', DB, 'psql', '-U', user, '-d', 'postgres', '-At', '-c', sql], {
    encoding: 'utf8',
  }).trim();

const d = LAB ? describe : describe.skip;

d('factor confirmation permission, on a real local stack', () => {
  let admin: SupabaseClient;
  let userId = '';
  let token = '';
  const entryWord = ['lab', randomUUID().slice(0, 8), 'Aa1!'].join('-');
  const email = `lab-${randomUUID().slice(0, 8)}@example.test`;
  const rows = (factorId: string) =>
    psql(
      `select count(*), coalesce(max(extract(epoch from (expires_at - created_at)))::int, 0) from public.factor_confirm_permissions where factor_id = '${factorId}'`,
    );
  const statusOf = (factorId: string) =>
    psql(`select status from auth.mfa_factors where id = '${factorId}'`);
  const enrolledRows = (factorId: string) =>
    psql(
      `select count(*) from public.audit_logs where event = 'auth_factor.enrolled' and metadata->>'factor_id' = '${factorId}'`,
    );

  async function enrol(name: string) {
    const client = h.userClient as SupabaseClient;
    const { data, error } = await client.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: name,
    });
    if (error || !data) throw new Error(`enrol failed: ${error?.message}`);
    return { id: data.id, secret: data.totp.secret };
  }
  const code = (secret: string) => totpCodeFromBase32(secret, Date.now(), 0)!;

  it('sets up a made-up account and its session', async () => {
    h.env = {
      NEXT_PUBLIC_SUPABASE_URL: labEnv.API_URL!,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: labEnv.ANON_KEY!,
      SUPABASE_SERVICE_ROLE_KEY: labEnv.SERVICE_ROLE_KEY!,
    };
    expect(labEnv.API_URL).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):/);
    admin = createClient(labEnv.API_URL!, labEnv.SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const made = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      password: entryWord,
    });
    expect(made.error).toBeNull();
    userId = made.data.user!.id;
    h.userId = userId;
    const anon = createClient(labEnv.API_URL!, labEnv.ANON_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const signedIn = await anon.auth.signInWithPassword({
      email,
      password: entryWord,
    });
    expect(signedIn.error).toBeNull();
    token = signedIn.data.session!.access_token;
    h.userClient = anon;
    say(
      `SETUP account made, signed in; trigger present: ${psql("select count(*) from pg_trigger where tgname='trg_aa_factor_confirm_permission'")}`,
    );
  });

  it('a. the module on the real table', async () => {
    const { allowFactorConfirm, dropFactorConfirm, sweepFactorConfirmPermissions } =
      await import('./factor-confirm-permission');
    const factorId = randomUUID();
    expect(await allowFactorConfirm(userId, factorId)).toBe('written');
    say(`a1 allowFactorConfirm -> written; rows,lifetime_s = ${rows(factorId)}`);
    expect(rows(factorId)).toBe('1|90');
    expect(await allowFactorConfirm(userId, factorId)).toBe('written');
    say(`a2 second call same factor; rows,lifetime_s = ${rows(factorId)}`);
    expect(rows(factorId)).toBe('1|90');
    await dropFactorConfirm(factorId);
    say(`a3 dropFactorConfirm; rows = ${rows(factorId)}`);
    expect(rows(factorId).startsWith('0|')).toBe(true);
    // An old row: created two days ago, expiry one minute later (inside the table's lifetime rule).
    // (Another account's id: this account's own write would sweep its expired rows itself.)
    const old = randomUUID();
    const ins = await admin.from('factor_confirm_permissions' as never).insert({
      factor_id: old,
      user_id: randomUUID(),
      created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      expires_at: new Date(Date.now() - 2 * 86_400_000 + 60_000).toISOString(),
    } as never);
    expect(ins.error).toBeNull();
    const young = randomUUID();
    await allowFactorConfirm(userId, young);
    say(`a4 before sweep: old row ${rows(old)}, live row ${rows(young)}`);
    expect(await sweepFactorConfirmPermissions()).toEqual({ ok: true, missing: false });
    say(`a5 after sweep: old row ${rows(old)}, live row ${rows(young)}`);
    expect(rows(old).startsWith('0|')).toBe(true);
    expect(rows(young).startsWith('1|')).toBe(true);
    await dropFactorConfirm(young);
  });

  it('b. set-up end to end: permission, then verify', async () => {
    const { verifyEnrollmentAction } = await import('@/server/actions/mfa');
    const f = await enrol('Lab phone one');
    h.verifyCalls = 0;
    const res = await verifyEnrollmentAction({
      factorId: f.id,
      code: code(f.secret),
      password: entryWord,
    });
    say(
      `b action answer: ${JSON.stringify(res)}; verify calls ${h.verifyCalls}; status ${statusOf(f.id)}; permission rows ${rows(f.id)}; auth_factor.enrolled rows ${enrolledRows(f.id)}`,
    );
    expect(res.ok).toBe(true);
    expect(statusOf(f.id)).toBe('verified');
    expect(rows(f.id).startsWith('0|')).toBe(true);
    expect(enrolledRows(f.id)).toBe('1');
    await (h.userClient as SupabaseClient).auth.mfa
      .unenroll({ factorId: f.id })
      .catch(() => undefined);
  });

  it('c. verify without the permission is refused; a failed write never reaches verify', async () => {
    const f = await enrol('Lab phone two');
    const client = h.userClient as SupabaseClient;
    const ch = await client.auth.mfa.challenge({ factorId: f.id });
    const v = await client.auth.mfa.verify({
      factorId: f.id,
      challengeId: ch.data!.id,
      code: code(f.secret),
    });
    say(
      `c1 direct verify, no permission: status=${(v.error as { status?: number } | null)?.status} code=${(v.error as { code?: string } | null)?.code}; factor ${statusOf(f.id)}`,
    );
    expect(v.error).not.toBeNull();
    expect(statusOf(f.id)).toBe('unverified');

    // A failed write: the lab database revokes INSERT from the service role, then restores it.
    const { verifyEnrollmentAction } = await import('@/server/actions/mfa');
    psql('revoke insert on public.factor_confirm_permissions from service_role');
    try {
      h.verifyCalls = 0;
      const res = await verifyEnrollmentAction({
        factorId: f.id,
        code: code(f.secret),
        password: entryWord,
      });
      say(
        `c2 write failed (insert revoked in the lab DB): action answer ${JSON.stringify(res)}; verify calls ${h.verifyCalls}; factor ${statusOf(f.id)}`,
      );
      expect(res.ok).toBe(false);
      expect(h.verifyCalls).toBe(0);
    } finally {
      psql('grant insert on public.factor_confirm_permissions to service_role');
    }
    await client.auth.mfa.unenroll({ factorId: f.id }).catch(() => undefined);
  });

  it('d. the service refuses after a written permission that has already ended', async () => {
    const { verifyEnrollmentAction } = await import('@/server/actions/mfa');
    const f = await enrol('Lab phone three');
    h.reports.length = 0;
    h.verifyCalls = 0;
    h.beforeVerify = () => {
      psql(
        `update public.factor_confirm_permissions set created_at = now() - interval '4 minutes', expires_at = now() - interval '1 minute' where factor_id = '${f.id}'`,
      );
    };
    const res = await verifyEnrollmentAction({
      factorId: f.id,
      code: code(f.secret),
      password: entryWord,
    });
    h.beforeVerify = null;
    const refused = h.reports.filter((r) => r.tag === 'factor_confirm_refused_after_permission');
    say(
      `d action answer: ${JSON.stringify(res)}; verify calls ${h.verifyCalls}; factor ${statusOf(f.id)}; refused-after-permission reports ${refused.length} ${JSON.stringify(refused)}; leftover permission rows ${rows(f.id)}`,
    );
    expect(res.ok).toBe(false);
    expect(statusOf(f.id)).toBe('unverified');
    expect(refused).toHaveLength(1);
    expect(rows(f.id).startsWith('0|')).toBe(true);
    await (h.userClient as SupabaseClient).auth.mfa
      .unenroll({ factorId: f.id })
      .catch(() => undefined);
  });

  it('e. a table that is not there answers not_installed', async () => {
    const { allowFactorConfirm } = await import('./factor-confirm-permission');
    const probe = async () => {
      const r = await admin.from('factor_confirm_permissions' as never).insert({
        factor_id: randomUUID(),
        user_id: userId,
        expires_at: new Date(Date.now() + 1000).toISOString(),
      } as never);
      return (r.error as { code?: string } | null)?.code ?? 'none';
    };
    psql('drop trigger trg_aa_factor_confirm_permission on auth.mfa_factors', 'supabase_admin');
    psql('drop table public.factor_confirm_permissions');
    try {
      const right = await allowFactorConfirm(userId, randomUUID());
      say(`e1 right after the drop: module answer ${right}; PostgREST code ${await probe()}`);
      psql("notify pgrst, 'reload schema'");
      await new Promise((r) => setTimeout(r, 3000));
      const later = await allowFactorConfirm(userId, randomUUID());
      say(`e2 after notify reload: module answer ${later}; PostgREST code ${await probe()}`);
      expect(later).toBe('not_installed');
    } finally {
      for (const f of [
        '0637_factor_confirm_permissions_table.sql',
        '0638_factor_confirm_follows_permission.sql',
      ]) {
        execFileSync(
          'docker',
          ['exec', '-i', DB, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'],
          {
            input: readFileSync(`${process.env.FACTOR_CONFIRM_LAB_MIGRATIONS}/${f}`),
          },
        );
      }
      psql("notify pgrst, 'reload schema'");
      await new Promise((r) => setTimeout(r, 3000));
      say(
        `e3 restored: trigger ${psql("select count(*) from pg_trigger where tgname='trg_aa_factor_confirm_permission'")}, table ${psql("select to_regclass('public.factor_confirm_permissions')")}`,
      );
    }
  });

  it('f. the bridge factor: verify passes with the permission and is refused without', async () => {
    const { enrolTotpAs, challengeAndVerifyAs } = await import('./passkey-auth');
    const { allowFactorConfirm, dropFactorConfirm } = await import('./factor-confirm-permission');
    const without = await enrolTotpAs(token, 'sp-passkey-bridge-aaaaaaaaaaaa');
    if (!without.ok) throw new Error('enrol refused');
    const refused = await challengeAndVerifyAs(token, without.factorId, code(without.secret));
    say(
      `f1 bridge verify without permission: ${JSON.stringify(refused)}; factor ${statusOf(without.factorId)}`,
    );
    expect(refused.ok).toBe(false);
    expect(statusOf(without.factorId)).toBe('unverified');
    expect(await allowFactorConfirm(userId, without.factorId)).toBe('written');
    const passed = await challengeAndVerifyAs(token, without.factorId, code(without.secret));
    await dropFactorConfirm(without.factorId);
    say(
      `f2 bridge verify with permission: ok=${passed.ok}; factor ${statusOf(without.factorId)}; permission rows ${rows(without.factorId)}`,
    );
    expect(passed.ok).toBe(true);
    expect(statusOf(without.factorId)).toBe('verified');
  });
});
