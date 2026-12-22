/**
 * LAB RUN against a real local Supabase stack. Skipped unless
 * AUTH_MAILS_LAB_ENV names a file with SUPABASE_URL, ANON_KEY and
 * SERVICE_ROLE_KEY lines of a LOCAL stack (never production). Drives the real
 * notifier module, real PostgREST, real GoTrue and the 0572 triggers; only
 * the mail sender is replaced by a recorder. Made-up accounts only. Writes
 * what it read back from the database to AUTH_MAILS_LAB_OUT.
 */
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

const LAB = process.env.AUTH_MAILS_LAB_ENV;
const OUT = process.env.AUTH_MAILS_LAB_OUT ?? '/dev/null';
const DB = process.env.AUTH_MAILS_LAB_DB; // the local db container name (for psql)

const labEnv: Record<string, string> = {};
if (LAB) {
  for (const line of readFileSync(LAB, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)="?([^"]*)"?$/);
    if (m) labEnv[m[1]!] = m[2]!;
  }
}

const h = vi.hoisted(() => ({
  sent: [] as Array<{ to: string; subject: string; text: string }>,
  env: {} as Record<string, string>,
}));

vi.mock('@/lib/env', () => ({
  get env() {
    return h.env;
  },
}));
vi.mock('@/lib/error-reporter', () => ({
  reportError: async (e: unknown, c: unknown) => {
    appendFileSync(process.env.AUTH_MAILS_LAB_OUT ?? '/dev/null', `REPORT ${JSON.stringify({ m: (e as Error).message, c })}\n`);
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/email/resend', () => ({
  sendEmail: async (m: { to: string; subject: string; text: string }) => {
    h.sent.push({ to: m.to, subject: m.subject, text: m.text });
    return { ok: true };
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


import { HANDLED_EVENT, NOTICE_EVENT, markerId, runAuthenticatorChangeMails } from './authenticator-change-mails';

function log(label: string, value: unknown) {
  appendFileSync(OUT, `\n## ${label}\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`);
}

function base32(buf: string): Buffer {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of buf.replace(/=+$/, '').toUpperCase()) bits += A.indexOf(c).toString(2).padStart(5, '0');
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totp(secret: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac('sha1', base32(secret)).update(counter).digest();
  const o = hmac[hmac.length - 1]! & 0xf;
  const n = ((hmac[o]! & 0x7f) << 24) | (hmac[o + 1]! << 16) | (hmac[o + 2]! << 8) | hmac[o + 3]!;
  return String(n % 1_000_000).padStart(6, '0');
}
const psql = (sql: string) =>
  execFileSync('docker', ['exec', DB!, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-c', sql], { encoding: 'utf8' }).trim();

describe.skipIf(!LAB)('authenticator change mails against a real local database', () => {
  const run = (afterMs = 10 * 60_000) =>
    runAuthenticatorChangeMails({ now: () => Date.now() + afterMs, sleep: async () => undefined });
  // Untyped on purpose: the lab reads tables the generated types may not list.
  let sb: SupabaseClient<any, 'public', any>;
  const suffix = randomUUID().slice(0, 8);
  // The made-up accounts' sign-in value, built at run time.
  const labEntry = ['lab', suffix, 'entry'].join('-');
  const orgId = randomUUID();

  async function member(label: string, opts: { role?: string; org?: boolean } = {}) {
    const email = `${label}-${suffix}@example.test`;
    const made = await sb.auth.admin.createUser({ email, password: labEntry, email_confirm: true, user_metadata: { full_name: `${label} Person` } });
    expect(made.error).toBeNull();
    const id = made.data.user!.id;
    await sb.from('user_profiles').upsert({ id, email, full_name: `${label} Person` });
    if (opts.org !== false) {
      const r = await sb.from('organization_members').insert({ organization_id: orgId, user_id: id, role: opts.role ?? 'staff', accepted_at: new Date().toISOString() });
      expect(r.error).toBeNull();
    }
    return { id, email };
  }

  /** Enrol and verify a TOTP factor through GoTrue as the account (the Auth server's own insert and update). */
  async function enrolVerified(a: { email: string }, name = 'lab authenticator') {
    const user = createClient(labEnv.SUPABASE_URL!, labEnv.ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    const si = await user.auth.signInWithPassword({ email: a.email, password: labEntry });
    expect(si.error).toBeNull();
    const en = await user.auth.mfa.enroll({ factorType: 'totp', friendlyName: name });
    expect(en.error).toBeNull();
    const factorId = en.data!.id;
    const ch = await user.auth.mfa.challenge({ factorId });
    const vf = await user.auth.mfa.verify({ factorId, challengeId: ch.data!.id, code: totp(en.data!.totp.secret) });
    expect(vf.error).toBeNull();
    return { factorId, user };
  }

  const rowsFor = async (userId: string) =>
    (await sb.from('audit_logs').select('id, organization_id, user_id, event, metadata, created_at').or(`user_id.eq.${userId},metadata->>entity_id.eq.${userId}`).order('created_at')).data ?? [];
  const mailsTo = (email: string) => h.sent.filter((m) => m.to === email);

  it('setup: a local stack, no mail key, an organization with an owner and an admin', async () => {
    h.env = {
      NEXT_PUBLIC_SUPABASE_URL: labEnv.SUPABASE_URL!,
      SUPABASE_SERVICE_ROLE_KEY: labEnv.SERVICE_ROLE_KEY!,
      NEXT_PUBLIC_APP_URL: 'https://app.example.test',
    };
    expect(labEnv.SUPABASE_URL).toMatch(/^http:\/\/(127\.0\.0\.1|localhost)/);
    expect(process.env.RESEND_API_KEY).toBeUndefined();
    expect(h.env.RESEND_API_KEY).toBeUndefined();
    sb = createClient(labEnv.SUPABASE_URL!, labEnv.SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
    const o = await sb.from('organizations').insert({ id: orgId, name: `Lab Org ${suffix}`, slug: `lab-${suffix}` });
    expect(o.error).toBeNull();
    log('setup', { mailKeyPresent: false, orgId });
  });

  let owner: { id: string; email: string };
  let admin: { id: string; email: string };

  it('a. a verified factor made through the Auth server: one mail, notice row, admin notice; a second run sends nothing', async () => {
    owner = await member('owner', { role: 'owner' });
    admin = await member('admin', { role: 'admin' });
    const a = await member('alice');
    const { factorId } = await enrolVerified(a);
    const db = await rowsFor(a.id);
    log('a: the database rows read back after the verify', db);
    const rec = db.find((r) => r.event === 'auth_factor.enrolled')!;
    expect((rec.metadata as Record<string, unknown>).source).toBe('database');
    expect((rec.metadata as Record<string, unknown>).factor_id).toBe(factorId);

    expect(h.sent).toHaveLength(0);
    const young = await runAuthenticatorChangeMails({ sleep: async () => undefined });
    expect(h.sent).toHaveLength(0);
    log('a: a run now (younger than the wait): nothing sent', young);

    const first = await run();
    log('a: run 1 (stepped past the wait)', first);
    log('a: mails recorded', h.sent.map((m) => ({ to: m.to, subject: m.subject })));
    expect(mailsTo(a.email)).toHaveLength(1);
    expect(mailsTo(a.email)[0]!.subject).toBe('An authenticator was added to your StockPilot account');
    expect(mailsTo(owner.email)).toHaveLength(1);
    expect(mailsTo(admin.email)).toHaveLength(1);
    const before = h.sent.length;
    const second = await run(11 * 60_000);
    log('a: run 2', second);
    expect(h.sent).toHaveLength(before);

    const after = await rowsFor(a.id);
    const notice = (await sb.from('audit_logs').select('id, organization_id, user_id, event, metadata').eq('id', markerId(rec.id as string, 'notice'))).data;
    log('a: notice row', notice);
    expect(notice).toHaveLength(1);
    expect(notice![0]!.event).toBe(NOTICE_EVENT);
    expect(notice![0]!.organization_id).toBe(orgId);
    const markers = (await sb.from('audit_logs').select('id, organization_id, event, metadata').in('id', [markerId(rec.id as string, 'person'), markerId(rec.id as string, 'admin')])).data!;
    log('a: markers', markers);
    expect(markers.map((m) => (m.metadata as Record<string, unknown>).outcome).sort()).toEqual(['notified', 'sent']);
    const notes = (await sb.from('notifications').select('user_id, type, title, body, link').eq('type', 'security.authenticator_added_unrecorded').eq('metadata->>member_id', a.id)).data!;
    log('a: in-app notices read back', notes);
    expect(notes.map((n) => n.user_id).sort()).toEqual([admin.id, owner.id].sort());
    log('a: every audit row of the account after both runs', after);
  });

  it('b. the app row written by the real audit() writer: no admin notice, marker app_record_found', async () => {
    const b = await member('bob');
    // The app's own order: the database row first, then audit() writes mfa.enrolled with the factor id.
    const { factorId } = await enrolVerified(b);
    // The suite stubs audit() globally (src/test/setup.ts); the lab wants the real writer.
    const { audit } = await vi.importActual<typeof import('@/server/services/audit')>('@/server/services/audit');
    const seen: string[] = [];
    for (const k of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void seen.push(`${k}: ${a.map(String).join(' ')}`));
    await audit(
      { event: 'mfa.enrolled', entityType: 'user', entityId: b.id, extra: { factorId } },
      { organizationId: orgId, userId: b.id, role: 'staff', isSystem: false } as never,
    );
    await new Promise((r) => setTimeout(r, 1500));
    vi.restoreAllMocks();
    log('b: console output during audit()', seen);
    log('b: every mfa.enrolled row (debug)', (await sb.from('audit_logs').select('id, event, metadata').eq('event', 'mfa.enrolled')).data);
    const app = (await sb.from('audit_logs').select('id, organization_id, user_id, event, metadata').eq('event', 'mfa.enrolled').eq('metadata->>entity_id', b.id)).data!;
    log('b: the app row as audit() stored it', app);
    expect(app).toHaveLength(1);
    const before = h.sent.length;
    await run();
    const sentNow = h.sent.slice(before);
    log('b: mails of the run', sentNow.map((m) => ({ to: m.to, subject: m.subject })));
    expect(sentNow.map((m) => m.to)).toEqual([b.email]);
    const rec = (await rowsFor(b.id)).find((r) => r.event === 'auth_factor.enrolled')!;
    const admMarker = (await sb.from('audit_logs').select('metadata').eq('id', markerId(rec.id as string, 'admin'))).data!;
    log('b: admin marker', admMarker);
    expect((admMarker[0]!.metadata as Record<string, unknown>).outcome).toBe('app_record_found');
    expect((await sb.from('audit_logs').select('id').eq('id', markerId(rec.id as string, 'notice'))).data).toHaveLength(0);
  });

  it('c. a removed factor: one mail, once', async () => {
    const c = await member('carol');
    const { factorId, user } = await enrolVerified(c);
    await run(); // the added row is handled first
    const un = await user.auth.mfa.unenroll({ factorId });
    expect(un.error).toBeNull();
    const removedRow = (await rowsFor(c.id)).find((r) => r.event === 'auth_factor.unenrolled');
    log('c: the database row of the removal', removedRow);
    expect(removedRow).toBeTruthy();
    const before = mailsTo(c.email).length;
    await run(20 * 60_000);
    await run(21 * 60_000);
    const mails = mailsTo(c.email).slice(before);
    log('c: mails of the two runs', mails.map((m) => m.subject));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toBe('An authenticator was removed from your StockPilot account');
  });

  it('d. a passkey bridge added and removed: nothing mailed, hidden_factor markers', async () => {
    const d = await member('dave');
    const user = createClient(labEnv.SUPABASE_URL!, labEnv.ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    await user.auth.signInWithPassword({ email: d.email, password: labEntry });
    const en = await user.auth.mfa.enroll({ factorType: 'totp', friendlyName: `sp-passkey-bridge-${suffix}` });
    const factorId = en.data!.id;
    const sealedLab = ['v1', 'A'.repeat(16), 'A'.repeat(16), 'A'.repeat(22)].join('.');
    const credLab = 'A'.repeat(26);
    // The app records the bridge before it answers it (server/security/passkeys.ts); a made-up record.
    const ins = psql(
      `insert into public.passkey_bridges (user_id, factor_id, secret_ciphertext, key_version) values ('${d.id}','${factorId}','${sealedLab}',1) returning factor_id`,
    );
    log('d: bridge row inserted', ins);
    const ch = await user.auth.mfa.challenge({ factorId });
    const vf = await user.auth.mfa.verify({ factorId, challengeId: ch.data!.id, code: totp(en.data!.totp.secret) });
    expect(vf.error).toBeNull();
    const before = h.sent.length;
    await run();
    // Removal as the app does it: the passkey marked removed (the bridge record goes), then the factor.
    psql(
      `insert into public.member_passkeys (user_id, credential_id, public_key, counter, backup_eligible, backed_up, user_verified_at_registration, rp_id, name, removed_at, removed_reason) values ('${d.id}','${credLab}${suffix}',decode(repeat('a0',40),'hex'),0,false,false,true,'app.example.test','lab key', now(), 'member')`,
    );
    psql(`delete from public.passkey_bridges where user_id='${d.id}'`);
    const del = await sb.auth.admin.mfa.deleteFactor({ id: factorId, userId: d.id });
    expect(del.error).toBeNull();
    await run(20 * 60_000);
    const rows = await rowsFor(d.id);
    log('d: database rows', rows.map((r) => ({ event: r.event, factor: (r.metadata as Record<string, unknown>).factor_id })));
    expect(h.sent.slice(before).filter((m) => m.to === d.email)).toHaveLength(0);
    const markers = (await sb.from('audit_logs').select('id, event, metadata').eq('event', HANDLED_EVENT).in('metadata->>recorded_audit_id', rows.filter((r) => r.event.startsWith('auth_factor.')).map((r) => r.id as string))).data!;
    log('d: markers', markers.map((m) => m.metadata));
    expect(markers.length).toBeGreaterThanOrEqual(3);
    expect(markers.every((m) => (m.metadata as Record<string, unknown>).outcome === 'hidden_factor')).toBe(true);
  });

  it('e. an account with no organization: the person mailed, no admin part', async () => {
    const e = await member('erin', { org: false });
    await enrolVerified(e);
    const rec = (await rowsFor(e.id)).find((r) => r.event === 'auth_factor.enrolled')!;
    log('e: database row', rec);
    expect(rec.organization_id).toBeNull();
    const before = h.sent.length;
    await run();
    expect(h.sent.slice(before).map((m) => m.to)).toEqual([e.email]);
    const ids = [markerId(rec.id as string, 'person'), markerId(rec.id as string, 'admin'), markerId(rec.id as string, 'notice')];
    const found = (await sb.from('audit_logs').select('id, metadata').in('id', ids)).data!;
    log('e: markers and notice', found);
    expect(found.map((f) => f.id)).toEqual([ids[0]]);
  });

  it('f. a second insert of a marker id answers 23505, and the audit table triggers leave the rows alone', async () => {
    const rec = (await sb.from('audit_logs').select('id').eq('event', HANDLED_EVENT).limit(1)).data![0]!;
    const row = { id: rec.id as string, organization_id: null, user_id: null, event: HANDLED_EVENT, metadata: { x: 1 } };
    const again = await sb.from('audit_logs').insert(row);
    log('f: second insert of an existing marker id', again.error);
    expect(again.error?.code).toBe('23505');
    log('f: triggers on audit_logs', psql(`select tgname, tgenabled from pg_trigger where tgrelid='public.audit_logs'::regclass and not tgisinternal order by 1`));
    const mine = (await sb.from('audit_logs').select('id, organization_id, user_id, event, metadata, deleted_users').in('event', [HANDLED_EVENT, NOTICE_EVENT]).limit(3)).data! as Array<Record<string, unknown>>;
    log('f: our rows as stored after all triggers (deleted_users is the 0393 stamp)', mine);
    expect(mine.every((r) => r.deleted_users === null || Object.keys(r.deleted_users as object).length === 0)).toBe(true);
    const copies = psql(`select count(*) from public.audit_logs where event in ('${HANDLED_EVENT}','${NOTICE_EVENT}')`);
    log('f: our rows in audit_logs', copies);
  });
});
