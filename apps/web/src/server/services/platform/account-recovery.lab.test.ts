// @vitest-environment node
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * OPT-IN RUN OF RECOVER ACCOUNT ACCESS AGAINST A REAL LOCAL STACK. Skipped
 * unless RECOVERY_LAB_PROJECT names the local stack's project id (and
 * RECOVERY_LAB_OUT the folder the evidence is written to). Run:
 *
 *   RECOVERY_LAB_PROJECT=spacctrecover RECOVERY_LAB_OUT=<folder> \
 *     npx vitest run src/server/services/platform/account-recovery.lab.test.ts
 *
 * Real: the service function, the service-role client against the stack's
 * PostgREST, the stack's Auth server (enrolment, verification, sessions,
 * refresh, password sign-in), the database's own functions, checks and
 * recorders, the rate limiter, the platform audit writer, the organization
 * audit writer and the session revoke. Stubbed, and only these: the console
 * gate (allowed or refused, per case), the mail sender (a recorder: the
 * real sender is never loaded, and no mail key is read), the realtime
 * broadcast, the error reporter (a recorder), request headers, and, in the
 * failed-delete cases only, ONE Auth call (deleteFactor for one named id).
 * The stack's keys are read in this process from `supabase status` and are
 * never printed or written. Made-up people only (example.test).
 */

const PROJECT = process.env.RECOVERY_LAB_PROJECT ?? '';
const OUT = process.env.RECOVERY_LAB_OUT ?? '';
const ENABLED = /^[a-z0-9]{3,40}$/.test(PROJECT) && OUT.length > 0;
const REPO = path.resolve(__dirname, '../../../../../..');

const lab = vi.hoisted(() => ({
  url: '',
  anon: '',
  service: '',
  gate: 'allowed' as 'allowed' | 'refused',
  adminId: '',
  adminEmail: '',
  failDelete: new Set<string>(),
  mails: [] as Array<{ keys: string[]; to: string; facts: unknown }>,
  reports: [] as string[],
}));

vi.mock('@/lib/env', () => ({
  env: {
    get NEXT_PUBLIC_SUPABASE_URL() {
      return lab.url;
    },
    get NEXT_PUBLIC_SUPABASE_ANON_KEY() {
      return lab.anon;
    },
    get SUPABASE_SERVICE_ROLE_KEY() {
      return lab.service;
    },
    NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({}) }));
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastSessionsRevoked: vi.fn(async () => {}) }));
vi.mock('@/lib/error-reporter', () => ({
  reportError: vi.fn(async (e: unknown) => {
    lab.reports.push(e instanceof Error ? e.message : String(e));
  }),
}));
vi.mock('@/lib/auth/platform-admin', () => ({
  isPlatformAdmin: (email: string | null) => email !== null && email === lab.adminEmail,
  checkPlatformAdmin: async () =>
    lab.gate === 'allowed'
      ? {
          ok: true,
          session: { userId: lab.adminId },
          verifiedEmail: lab.adminEmail,
          verifiedUserId: lab.adminId,
        }
      : { ok: false, reason: 'forbidden' },
}));
// The mail sender is a recorder: it records which keys the call carried (the
// recipient and the facts only) and sends nothing.
vi.mock('@/server/security/platform-recovery-email', () => ({
  sendPlatformAccessRecoveredEmail: async (to: string, _userId: string, facts: unknown) => {
    lab.mails.push({ keys: Object.keys(facts as object), to, facts });
    return true;
  },
}));
// The real client, with ONE call stubbed when a case asks: deleteFactor for a
// named factor id answers an error. Everything else is the real client.
vi.mock('@/lib/supabase/admin', async () => {
  const { createClient: make } = await import('@supabase/supabase-js');
  return {
    createAdminClient: () => {
      const c = make(lab.url, lab.service, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const mfa = c.auth.admin.mfa as unknown as {
        deleteFactor: (a: { id: string; userId: string }) => Promise<unknown>;
      };
      const real = mfa.deleteFactor.bind(mfa);
      mfa.deleteFactor = async (a) =>
        lab.failDelete.has(a.id) ? { data: null, error: { message: 'stubbed failure' } } : real(a);
      return c;
    },
  };
});

import { recoverAccountAccess } from './account-recovery';

const evidence: Record<string, unknown> = {};
let svc: SupabaseClient;
const CONTAINER = `supabase_db_${PROJECT}`;

function psql(sql: string): string {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    { encoding: 'utf8' },
  ).trim();
}

function base32decode(s: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of s.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
function totp(secret: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac('sha1', base32decode(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  const n = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
  return String(n).padStart(6, '0');
}

const anonClient = () =>
  createClient(lab.url, lab.anon, { auth: { autoRefreshToken: false, persistSession: false } });

interface Person {
  id: string;
  email: string;
  entryWord: string;
}
async function makePerson(tag: string, withOrg = true): Promise<Person> {
  const email = `lab-${tag}-${randomUUID().slice(0, 8)}@example.test`;
  const entryWord = `Pw-${randomBytes(9).toString('base64url')}-1aA`;
  const { data, error } = await svc.auth.admin.createUser({ email, password: entryWord, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser: ${error?.message}`);
  const id = data.user.id;
  if (withOrg) {
    const slug = `lab-${randomUUID().slice(0, 8)}`;
    const org = psql(`insert into public.organizations (name, slug) values ('Lab Org ${slug}', '${slug}') returning id`).split('\n')[0]!;
    psql(`insert into public.organization_members (organization_id, user_id, role, accepted_at) values ('${org}', '${id}', 'owner', now())`);
    psql(`update public.user_profiles set default_organization_id = '${org}' where id = '${id}'`);
  }
  return { id, email, entryWord };
}
async function makeAdmin(): Promise<void> {
  const a = await makePerson('console', false);
  lab.adminId = a.id;
  lab.adminEmail = a.email;
  lab.mails.length = 0;
  lab.failDelete.clear();
  lab.gate = 'allowed';
}

/** Signs in, enrols a verified authenticator app, and returns the client at aal2. */
async function enrolApp(p: Person, name: string, existing?: SupabaseClient) {
  // A second factor is enrolled on the first one's aal2 session.
  const client = existing ?? anonClient();
  if (!existing) {
    const si = await client.auth.signInWithPassword({ email: p.email, password: p.entryWord });
    if (si.error) throw new Error(`signIn: ${si.error.message}`);
  }
  const en = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: name });
  if (en.error || !en.data) throw new Error(`enroll: ${en.error?.message}`);
  const ch = await client.auth.mfa.challenge({ factorId: en.data.id });
  if (ch.error || !ch.data) throw new Error(`challenge: ${ch.error?.message}`);
  const vf = await client.auth.mfa.verify({
    factorId: en.data.id,
    challengeId: ch.data.id,
    code: totp(en.data.totp.secret),
  });
  if (vf.error) throw new Error(`verify: ${vf.error.message}`);
  return { client, factorId: en.data.id };
}
async function factorsOf(id: string) {
  const { data, error } = await svc.auth.admin.mfa.listFactors({ userId: id });
  if (error) throw new Error(error.message);
  return (data.factors ?? []).map((f) => ({ id: f.id, type: f.factor_type, status: f.status, name: f.friendly_name }));
}
async function rows(table: string, filter: (q: any) => any, cols = '*'): Promise<any> {
  const { data, error } = await filter(svc.from(table).select(cols));
  if (error) return { error: { code: (error as { code?: string }).code, message: error.message } };
  return data;
}
async function platformAuditFor(id: string) {
  return rows('platform_admin_audit', (q) => q.eq('target_user_id', id), 'action, actor_user_id, detail');
}
async function orgAuditFor(id: string, event: string) {
  return rows('audit_logs', (q) => q.eq('user_id', id).eq('event', event), 'event, organization_id, user_id, metadata');
}
async function dbRecorderFor(id: string) {
  const r = await rows('audit_logs', (q) => q.contains('metadata', { target_user_id: id, source: 'database' }), 'event, organization_id, metadata');
  return Array.isArray(r)
    ? r.map((x) => ({ event: x.event, organization_id: x.organization_id, factor_type: (x.metadata as Record<string, unknown>).factor_type, made_as: (x.metadata as Record<string, unknown>).made_as, source: (x.metadata as Record<string, unknown>).source }))
    : r;
}
const press = (p: Person) => recoverAccountAccess({ targetUserId: p.id, confirmEmail: p.email });
const seedCodes = async (client: SupabaseClient) => {
  const { data, error } = await client.rpc('generate_mfa_recovery_codes');
  if (error) throw new Error(`codes: ${error.message}`);
  return (data as unknown[]).length;
};
const note = (k: string, v: unknown) => {
  evidence[k] = v;
};

/** A bridge: a reserved-name verified app factor, a passkey record and the bridge row. */
async function seedPasskey(p: Person) {
  const bridge = await enrolApp(p, `sp-passkey-bridge-${randomUUID().slice(0, 8)}`);
  const cred = randomBytes(24).toString('base64url');
  psql(
    `insert into public.member_passkeys (user_id, credential_id, public_key, backup_eligible, backed_up, user_verified_at_registration, rp_id, name) values ('${p.id}', '${cred}', decode('a0${randomBytes(40).toString('hex')}','hex'), false, false, true, 'localhost', 'Lab key')`,
  );
  const iv = randomBytes(12).toString('base64url');
  const ct = randomBytes(32).toString('base64url');
  const tag = randomBytes(16).toString('base64url');
  psql(
    `insert into public.passkey_bridges (user_id, factor_id, secret_ciphertext, key_version) values ('${p.id}', '${bridge.factorId}', 'v1.${iv}.${ct}.${tag}', 1)`,
  );
  return bridge;
}

beforeAll(() => {
  if (!ENABLED) return;
  const raw = execFileSync(path.join(REPO, 'node_modules/.bin/supabase'), ['status', '-o', 'json'], {
    cwd: REPO,
    encoding: 'utf8',
  });
  const j = JSON.parse(raw.slice(raw.indexOf('{'))) as Record<string, string>;
  lab.url = j.API_URL!;
  lab.anon = j.ANON_KEY!;
  lab.service = j.SERVICE_ROLE_KEY!;
  svc = createClient(lab.url, lab.service, { auth: { autoRefreshToken: false, persistSession: false } });
  expect(process.env.RESEND_API_KEY ?? '').toBe('');
});

afterAll(() => {
  if (!ENABLED) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, 'lab-run.json'), JSON.stringify(evidence, null, 2) + '\n');
});

describe.skipIf(!ENABLED)('recover account access against a real local stack', () => {
  it('the console gate refused: nothing is read or changed', async () => {
    await makeAdmin();
    const p = await makePerson('refused');
    const app = await enrolApp(p, 'Phone');
    lab.gate = 'refused';
    const res = await press(p);
    expect(res).toEqual({ ok: false, code: 'not_authorized' });
    const f = await factorsOf(p.id);
    expect(f).toHaveLength(1);
    expect(lab.mails).toHaveLength(0);
    expect(await platformAuditFor(p.id)).toEqual([]);
    note('gate_refused', { result: res, factorsAfter: f.length, mails: lab.mails.length });
    void app;
  });

  it('a. verified app, recovery codes, a second session: everything cleared, one mail, password sign-in is not asked for a code', async () => {
    await makeAdmin();
    const p = await makePerson('a');
    const first = await enrolApp(p, 'Phone');
    const codes = await seedCodes(first.client);
    const second = anonClient();
    expect((await second.auth.signInWithPassword({ email: p.email, password: p.entryWord })).error).toBeNull();
    const before = {
      factors: await factorsOf(p.id),
      recoveryCodes: (await rows('mfa_recovery_codes', (q) => q.eq('user_id', p.id), 'id, used_at')) as unknown[],
      sessions: psql(`select count(*) from auth.sessions where user_id = '${p.id}'`),
    };
    expect(codes).toBe(10);

    const res = await press(p);
    expect(res).toMatchObject({ ok: true, changed: true, steps: { authenticatorsRemoved: 1, sessionsEnded: true, emailSent: true, recorded: true, accountLogged: true, authenticatorLeft: false } });

    const afterFactors = await factorsOf(p.id);
    const afterCodes = await rows('mfa_recovery_codes', (q) => q.eq('user_id', p.id), 'id');
    const afterSessions = psql(`select count(*) from auth.sessions where user_id = '${p.id}'`);
    const refreshSecond = await second.auth.refreshSession();
    const refreshFirst = await first.client.auth.refreshSession();
    const pa = await platformAuditFor(p.id);
    const oa = await orgAuditFor(p.id, 'mfa.recovery.platform_cleared');
    const signIn = anonClient();
    const si = await signIn.auth.signInWithPassword({ email: p.email, password: p.entryWord });
    const aal = await signIn.auth.mfa.getAuthenticatorAssuranceLevel();

    expect(afterFactors).toEqual([]);
    expect(afterCodes).toEqual([]);
    expect(afterSessions).toBe('0');
    expect(refreshSecond.error).not.toBeNull();
    expect(refreshFirst.error).not.toBeNull();
    expect(pa).toHaveLength(1);
    expect(pa[0]).toMatchObject({ action: 'user_sign_in_method_removed' });
    expect(oa).toHaveLength(1);
    expect(oa[0]!.organization_id).not.toBeNull();
    expect(lab.mails).toHaveLength(1);
    expect(lab.mails[0]!.keys).toEqual(['signedOutEverywhere']);
    expect(lab.mails[0]!.to).toBe(p.email);
    expect(si.error).toBeNull();
    expect(aal.data).toMatchObject({ currentLevel: 'aal1', nextLevel: 'aal1' });

    note('a', {
      before: { factors: before.factors, recoveryCodeRows: before.recoveryCodes.length, sessions: before.sessions },
      result: res,
      after: {
        authFactors: afterFactors,
        recoveryCodeRows: Array.isArray(afterCodes) ? afterCodes.length : afterCodes,
        sessions: afterSessions,
        refreshOfSecondSession: refreshSecond.error?.message ?? 'ACCEPTED',
        refreshOfFirstSession: refreshFirst.error?.message ?? 'ACCEPTED',
        platformAuditRows: pa,
        organizationAuditRows: oa.map((r: any) => ({ event: r.event, has_organization: r.organization_id !== null, metadata: r.metadata })),
        mailRecorder: structuredClone(lab.mails),
        signInAfter: si.error ? si.error.message : 'ok',
        assuranceAfterSignIn: aal.data,
      },
      databaseRecorder: await dbRecorderFor(p.id),
    });
  });

  it('b. a passkey record and its bridge factor: passkey_remove_all (support) accepted, bridge row and factor gone', async () => {
    await makeAdmin();
    const p = await makePerson('b');
    const bridge = await seedPasskey(p);
    const before = {
      passkeys: await rows('member_passkeys', (q) => q.eq('user_id', p.id).is('removed_at', null), 'id'),
      bridgeRows: await rows('passkey_bridges', (q) => q.eq('user_id', p.id), 'factor_id'),
      factors: await factorsOf(p.id),
    };
    expect((before.passkeys as unknown[]).length).toBe(1);
    const res = await press(p);
    expect(res).toMatchObject({ ok: true, changed: true, steps: { passkeysRemoved: 1, authenticatorsRemoved: 1, authenticatorLeft: false, sessionsEnded: true, emailSent: true } });
    const after = {
      activePasskeys: await rows('member_passkeys', (q) => q.eq('user_id', p.id).is('removed_at', null), 'id'),
      removedPasskeys: await rows('member_passkeys', (q) => q.eq('user_id', p.id).not('removed_at', 'is', null), 'removed_reason'),
      bridgeRows: await rows('passkey_bridges', (q) => q.eq('user_id', p.id), 'factor_id'),
      factors: await factorsOf(p.id),
    };
    expect(after.activePasskeys).toEqual([]);
    expect(after.removedPasskeys).toEqual([{ removed_reason: 'support' }]);
    expect(after.bridgeRows).toEqual([]);
    expect(after.factors).toEqual([]);
    expect(lab.mails).toHaveLength(1);
    note('b', {
      bridgeFactorId_was_listed: before.factors.some((f) => f.id === bridge.factorId),
      before: { activePasskeys: (before.passkeys as unknown[]).length, bridgeRows: (before.bridgeRows as unknown[]).length, factors: before.factors },
      result: res,
      after,
      platformAuditRows: await platformAuditFor(p.id),
      mailRecorder: structuredClone(lab.mails),
      databaseRecorder: await dbRecorderFor(p.id),
    });
  });

  it('c. an account with no authenticator: nothing changed, no rows, no mail', async () => {
    await makeAdmin();
    const p = await makePerson('c');
    const sessionsBefore = (await anonClient().auth.signInWithPassword({ email: p.email, password: p.entryWord })).error;
    expect(sessionsBefore).toBeNull();
    const countBefore = psql(`select count(*) from auth.sessions where user_id = '${p.id}'`);
    const res = await press(p);
    expect(res).toEqual({ ok: true, changed: false });
    expect(psql(`select count(*) from auth.sessions where user_id = '${p.id}'`)).toBe(countBefore);
    expect(await platformAuditFor(p.id)).toEqual([]);
    expect(await orgAuditFor(p.id, 'mfa.recovery.platform_cleared')).toEqual([]);
    expect(lab.mails).toHaveLength(0);
    note('c', { result: res, sessionsBefore: countBefore, sessionsAfter: countBefore, platformAuditRows: 0, organizationAuditRows: 0, mails: 0 });
  });

  it('e1. two apps, one delete fails: no mail, records say why; the second press finishes and sends the one mail', async () => {
    await makeAdmin();
    const p = await makePerson('e1');
    const a1 = await enrolApp(p, 'Phone');
    const a2 = await enrolApp(p, 'Laptop', a1.client);
    expect(await factorsOf(p.id)).toHaveLength(2);
    lab.failDelete.add(a2.factorId);
    const first = await press(p);
    expect(first).toMatchObject({ ok: true, changed: true, steps: { authenticatorsRemoved: 1, authenticatorLeft: true, emailSent: false, emailNotSentReason: 'authenticator_left', sessionsEnded: true } });
    const left = await factorsOf(p.id);
    expect(left.map((f) => f.id)).toEqual([a2.factorId]);
    expect(lab.mails).toHaveLength(0);
    const audit1 = await platformAuditFor(p.id);
    const org1 = await orgAuditFor(p.id, 'mfa.recovery.platform_cleared');
    expect(audit1[0]!.detail).toMatchObject({ email_sent: false, email_not_sent_reason: 'authenticator_left' });
    expect(org1[0]!.metadata).toMatchObject({ email_sent: false, email_not_sent_reason: 'authenticator_left' });
    lab.failDelete.clear();
    const second = await press(p);
    expect(second).toMatchObject({ ok: true, changed: true, steps: { authenticatorsRemoved: 1, authenticatorLeft: false, emailSent: true } });
    expect(await factorsOf(p.id)).toEqual([]);
    expect(lab.mails).toHaveLength(1);
    note('e1', {
      firstPress: first,
      factorsLeftAfterFirst: left,
      mailsAfterFirst: 0,
      firstPressPlatformAudit: audit1,
      firstPressOrgAudit: org1.map((r: any) => r.metadata),
      secondPress: second,
      factorsAfterSecond: [],
      mailsAfterSecond: lab.mails.length,
    });
    void a1;
  });

  it('e2. passkey records removed but the bridge factor cannot be deleted: no mail, the passkeys are gone, the press that finishes sends it', async () => {
    await makeAdmin();
    const p = await makePerson('e2');
    const bridge = await seedPasskey(p);
    lab.failDelete.add(bridge.factorId);
    const first = await press(p);
    expect(first).toMatchObject({ ok: true, changed: true, steps: { passkeysRemoved: 1, authenticatorsRemoved: 0, authenticatorLeft: true, emailSent: false, emailNotSentReason: 'authenticator_left' } });
    expect(await rows('member_passkeys', (q) => q.eq('user_id', p.id).is('removed_at', null), 'id')).toEqual([]);
    expect(await rows('passkey_bridges', (q) => q.eq('user_id', p.id), 'factor_id')).toEqual([]);
    expect((await factorsOf(p.id)).map((f) => f.id)).toEqual([bridge.factorId]);
    expect(lab.mails).toHaveLength(0);
    lab.failDelete.clear();
    const second = await press(p);
    expect(second).toMatchObject({ ok: true, changed: true, steps: { authenticatorLeft: false, emailSent: true } });
    expect(await factorsOf(p.id)).toEqual([]);
    expect(lab.mails).toHaveLength(1);
    note('e2', {
      firstPress: first,
      passkeyRecordsAfterFirst: 'removed (support), bridge row gone',
      bridgeFactorLeft: true,
      mailsAfterFirst: 0,
      secondPress: second,
      factorsAfterSecond: [],
      mailsAfterSecond: lab.mails.length,
      platformAuditRows: (await platformAuditFor(p.id)).map((r: any) => r.detail),
    });
  });

  it('real answers worth stating: the service role may delete recovery codes and read member_passkeys', async () => {
    await makeAdmin();
    const p = await makePerson('grants');
    const app = await enrolApp(p, 'Phone');
    await seedCodes(app.client);
    const del = await svc.from('mfa_recovery_codes').delete().eq('user_id', p.id).select('id');
    const read = await svc.from('member_passkeys').select('id', { count: 'exact', head: true }).eq('user_id', p.id).is('removed_at', null);
    note('grants', {
      serviceRoleDeleteOfRecoveryCodes: del.error ? { code: del.error.code, message: del.error.message } : { deleted: (del.data ?? []).length },
      serviceRoleCountOfMemberPasskeys: read.error ? { code: read.error.code, message: read.error.message } : { count: read.count },
    });
    expect(del.error).toBeNull();
    expect(read.error).toBeNull();
  });
});
