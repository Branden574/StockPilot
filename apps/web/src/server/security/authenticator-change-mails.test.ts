/**
 * When the database records an authenticator added to or removed from an
 * account, the person is told by email, once; and when it records an added one
 * the app has no record of its own set-up for, the organization's owners and
 * admins are told once as well. Made-up data and fakes
 * only: no mail and no notice goes anywhere.
 *
 * A small in-memory database answers the reads and takes the inserts the job
 * makes (one primary key on audit_logs, as the real table has), so "once" is
 * tested against the same uniqueness the job relies on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  accounts: {} as Record<string, string | null>,
  sendEmail: vi.fn(async (_m: unknown): Promise<{ ok: boolean; status?: number }> => ({ ok: true })),
  notify: vi.fn(async (_n: unknown): Promise<string | null> => 'n-1'),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  buckets: new Map<string, { count: number; until: number }>(),
  limiterDown: false,
  insertError: null as null | { code: string },
  failTables: new Set<string>(),
  now: 0,
}));

vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://app.example.test' } }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/email/resend', () => ({ sendEmail: (m: unknown) => h.sendEmail(m) }));
vi.mock('@/server/services/notifications', () => ({ createNotification: (n: unknown) => h.notify(n) }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (key: string, limit: number, windowMs: number) => {
    if (h.limiterDown) return { allowed: false, count: limit, resetAt: 0, failed: true };
    const b = h.buckets.get(key);
    if (!b || b.until <= h.now) {
      h.buckets.set(key, { count: 1, until: h.now + windowMs });
      return { allowed: true, count: 1, resetAt: h.now + windowMs };
    }
    b.count += 1;
    return { allowed: b.count <= limit, count: b.count, resetAt: b.until };
  },
}));

function pick(row: Row, col: string): unknown {
  if (col.includes('->>')) {
    const [c, k] = col.split('->>');
    const meta = (row[c!] ?? {}) as Row;
    const v = meta[k!];
    return v === undefined || v === null ? null : String(v);
  }
  return row[col] ?? null;
}

function builder(table: string) {
  const preds: Array<(r: Row) => boolean> = [];
  let orders: Array<[string, boolean]> = [];
  let window: [number, number] | null = null;
  let max: number | null = null;
  let single = false;
  const run = () => {
    if (h.failTables.has(table)) return { data: null, error: { code: 'XX000' } };
    let rows = (h.tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
    for (const [c, asc] of [...orders].reverse()) {
      rows = [...rows].sort((a, b) => {
        const x = String(pick(a, c));
        const y = String(pick(b, c));
        return (x < y ? -1 : x > y ? 1 : 0) * (asc ? 1 : -1);
      });
    }
    if (window) rows = rows.slice(window[0], window[1] + 1);
    if (max !== null) rows = rows.slice(0, max);
    return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null };
  };
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => (preds.push((r) => pick(r, c) === v), q),
    in: (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(pick(r, c))), q),
    not: (c: string, _op: string, v: unknown) => (preds.push((r) => pick(r, c) !== v), q),
    is: (c: string, v: unknown) => (preds.push((r) => pick(r, c) === v), q),
    gte: (c: string, v: string) => (preds.push((r) => String(pick(r, c)) >= v), q),
    lte: (c: string, v: string) => (preds.push((r) => String(pick(r, c)) <= v), q),
    order: (c: string, o?: { ascending?: boolean }) => (orders.push([c, o?.ascending !== false]), q),
    range: (a: number, b: number) => ((window = [a, b]), q),
    limit: (n: number) => ((max = n), q),
    maybeSingle: () => ((single = true), q),
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    insert: async (row: Row) => {
      if (h.insertError) return { error: h.insertError };
      const rows = (h.tables[table] ??= []);
      if (table === 'audit_logs' && rows.some((r) => r.id === row.id)) return { error: { code: '23505' } };
      rows.push({ created_at: new Date(Date.parse('2030-01-01T12:00:00Z') + h.now).toISOString(), ...row });
      return { error: null };
    },
  };
  return q;
}

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (t: string) => builder(t),
    auth: {
      admin: {
        getUserById: async (id: string) =>
          id in h.accounts
            ? { data: { user: { email: h.accounts[id] } }, error: null }
            : { data: { user: null }, error: { status: 404 } },
      },
    },
  }),
}));

import {
  ADMIN_CAP,
  HANDLED_EVENT,
  LOOKBACK_MS,
  MAX_TRIES,
  NOTICE_EVENT,
  NOTICE_LINK,
  NOTICE_TYPE,
  ROW_CAP,
  WAIT_MS,
  markerId,
  runAuthenticatorChangeMails,
} from './authenticator-change-mails';

const NOW = Date.parse('2030-01-01T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const FACTOR = '33333333-3333-4333-8333-333333333333';
const noSleep = async () => undefined;

let seq = 0;
function recorded(over: Partial<Row> & { ageMs?: number; factor?: string; type?: string; user?: string } = {}): Row {
  seq += 1;
  const event = (over.event as string | undefined) ?? 'auth_factor.enrolled';
  return {
    id: `aaaaaaaa-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    organization_id: over.organization_id === undefined ? ORG : over.organization_id,
    user_id: over.user ?? USER,
    event,
    created_at: ago(over.ageMs ?? 10 * MIN),
    metadata: {
      entity_type: 'user',
      entity_id: over.user ?? USER,
      target_user_id: over.user ?? USER,
      source: 'database',
      made_as: 'auth_server',
      factor_id: over.factor ?? FACTOR,
      factor_type: over.type ?? 'totp',
    },
  };
}

function appRow(factor = FACTOR, org = ORG, user = USER): Row {
  return {
    id: `bbbbbbbb-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    organization_id: org,
    user_id: user,
    event: 'mfa.enrolled',
    created_at: ago(9 * MIN),
    metadata: { entity_type: 'user', entity_id: user, factorId: factor },
  };
}

function seedPeople() {
  h.accounts[USER] = 'member@example.test';
  h.tables.user_profiles = [
    { id: USER, full_name: 'Casey Member', email: 'member@example.test', disabled_at: null },
    { id: 'o1', full_name: 'Owen Owner', email: 'owner@example.test', disabled_at: null },
    { id: 'a1', full_name: 'Ada Admin', email: 'admin@example.test', disabled_at: null },
  ];
  h.tables.organization_members = [
    { organization_id: ORG, user_id: USER, role: 'staff', accepted_at: 'x', impersonation_expires_at: null, created_at: '1' },
    { organization_id: ORG, user_id: 'a1', role: 'admin', accepted_at: 'x', impersonation_expires_at: null, created_at: '2' },
    { organization_id: ORG, user_id: 'o1', role: 'owner', accepted_at: 'x', impersonation_expires_at: null, created_at: '3' },
  ];
  h.tables.organizations = [{ id: ORG, name: 'Example School' }];
}

const run = () => runAuthenticatorChangeMails({ now: () => NOW + h.now, sleep: noSleep });
const markers = () => (h.tables.audit_logs ?? []).filter((r) => r.event === HANDLED_EVENT);
const notices = () => (h.tables.audit_logs ?? []).filter((r) => r.event === NOTICE_EVENT);
const mailsTo = (addr: string) => h.sendEmail.mock.calls.filter((c) => (c[0] as { to: string }).to === addr);

beforeEach(() => {
  h.tables = { audit_logs: [], passkey_bridges: [], member_passkeys: [], organization_members: [], user_profiles: [], organizations: [] };
  h.accounts = {};
  h.buckets.clear();
  h.limiterDown = false;
  h.insertError = null;
  h.failTables.clear();
  h.now = 0;
  h.sendEmail.mockReset().mockResolvedValue({ ok: true });
  h.notify.mockReset().mockResolvedValue('n-1');
  h.report.mockClear();
  vi.useRealTimers();
  seedPeople();
});

describe('the person is told, once', () => {
  it('an added authenticator sends one mail to the account, with the words', async () => {
    h.tables.audit_logs!.push(recorded(), appRow());
    await run();
    const to = mailsTo('member@example.test');
    expect(to).toHaveLength(1);
    const m = to[0]![0] as { subject: string; text: string; html: string };
    expect(m.subject).toBe('An authenticator was added to your StockPilot account');
    expect(m.text).toContain('If this was not you, contact your administrator or StockPilot support right away.');
    expect(m.text).toContain('Authenticator app');
    expect(m.text).not.toContain(FACTOR);
    expect(m.html).not.toMatch(/\/reset|\/auth\/confirm|token/i);
  });

  it('a removed authenticator sends one mail saying removed', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    await run();
    const to = mailsTo('member@example.test');
    expect(to).toHaveLength(1);
    expect((to[0]![0] as { subject: string }).subject).toBe('An authenticator was removed from your StockPilot account');
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('a second run sends nothing more', async () => {
    h.tables.audit_logs!.push(recorded(), appRow());
    await run();
    h.now += 30 * MIN;
    await run();
    await run();
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    expect(markers().length).toBe(2);
  });

  it('two runs at once send one mail', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    await Promise.all([run(), run(), run()]);
    expect(mailsTo('member@example.test')).toHaveLength(1);
  });

  it('a marker lost after the send makes at most MAX_TRIES mails, never more', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    h.insertError = { code: '57014' };
    for (let i = 0; i < 10; i += 1) {
      await run();
      h.now += 10 * MIN;
    }
    expect(mailsTo('member@example.test').length).toBe(MAX_TRIES);
    expect(MAX_TRIES).toBeLessThanOrEqual(3);
  });

  it('the hidden factor of a passkey (the recorded bridge) is not mailed, added or removed', async () => {
    h.tables.passkey_bridges!.push({ user_id: USER, factor_id: FACTOR });
    h.tables.audit_logs!.push(recorded());
    await run();
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
    expect(markers().every((m) => (m.metadata as Row).outcome === 'hidden_factor')).toBe(true);

    h.tables.audit_logs!.length = 0;
    h.tables.passkey_bridges!.length = 0;
    const removed = recorded({ event: 'auth_factor.unenrolled' });
    h.tables.audit_logs!.push(removed);
    h.tables.member_passkeys!.push({
      id: 'p1', user_id: USER, removed_at: new Date(Date.parse(removed.created_at as string) - 2_000).toISOString(),
    });
    await run();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it('a removal with no last passkey marked removed near it is mailed', async () => {
    const removed = recorded({ event: 'auth_factor.unenrolled' });
    h.tables.audit_logs!.push(removed);
    h.tables.member_passkeys!.push({
      id: 'p2', user_id: USER, removed_at: new Date(Date.parse(removed.created_at as string) - 3 * 60 * MIN).toISOString(),
    });
    await run();
    expect(mailsTo('member@example.test')).toHaveLength(1);
  });

  it('a passkey removed near it while another passkey is still active does not hide a real removal', async () => {
    const removed = recorded({ event: 'auth_factor.unenrolled' });
    h.tables.audit_logs!.push(removed);
    h.tables.member_passkeys!.push(
      { id: 'p3', user_id: USER, removed_at: new Date(Date.parse(removed.created_at as string) - 2_000).toISOString() },
      { id: 'p4', user_id: USER, removed_at: null },
    );
    await run();
    expect(mailsTo('member@example.test')).toHaveLength(1);
  });

  it('a row with no organization: the person is mailed, no admin is told', async () => {
    h.tables.audit_logs!.push(recorded({ organization_id: null }));
    await run();
    expect(mailsTo('member@example.test')).toHaveLength(1);
    expect(h.notify).not.toHaveBeenCalled();
    expect(mailsTo('owner@example.test')).toHaveLength(0);
    expect(notices()).toHaveLength(0);
  });

  it('only rows the database wrote are read', async () => {
    const r = recorded();
    (r.metadata as Row).source = 'web';
    h.tables.audit_logs!.push(r);
    await run();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });
});

describe('the owners and admins are told, once, only when the app has no record', () => {
  it('the app row for the same factor is there: no notice', async () => {
    h.tables.audit_logs!.push(recorded(), appRow());
    await run();
    expect(h.notify).not.toHaveBeenCalled();
    expect(notices()).toHaveLength(0);
    expect(mailsTo('owner@example.test')).toHaveLength(0);
    expect(markers().some((m) => (m.metadata as Row).outcome === 'app_record_found')).toBe(true);
  });

  it('an app row for another factor does not count', async () => {
    h.tables.audit_logs!.push(recorded(), appRow('99999999-9999-4999-8999-999999999999'));
    await run();
    expect(notices()).toHaveLength(1);
  });

  it('the app row is found in another organization of the account', async () => {
    const other = '44444444-4444-4444-8444-444444444444';
    h.tables.organization_members!.push({
      organization_id: other, user_id: USER, role: 'staff', accepted_at: 'x', impersonation_expires_at: null, created_at: '0',
    });
    h.tables.audit_logs!.push(recorded(), appRow(FACTOR, other));
    await run();
    expect(notices()).toHaveLength(0);
  });

  it('the app row sits in the 25th organization of the account: no false notice', async () => {
    const orgs = Array.from({ length: 24 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    orgs.forEach((o, i) =>
      h.tables.organization_members!.push({
        organization_id: o, user_id: USER, role: 'staff', accepted_at: 'x', impersonation_expires_at: null, created_at: `0${String(i).padStart(2, '0')}`,
      }),
    );
    h.tables.audit_logs!.push(recorded(), appRow(FACTOR, orgs[23]!));
    await run();
    expect(notices()).toHaveLength(0);
  });

  it('no app row after the wait: one audit row, in-app notices and mail to owners and admins, with the words', async () => {
    h.tables.audit_logs!.push(recorded());
    await run();
    expect(notices()).toHaveLength(1);
    const row = notices()[0]!;
    expect(row.organization_id).toBe(ORG);
    expect(JSON.stringify(row.metadata)).not.toContain(FACTOR);
    const words =
      "An authenticator was added to Casey Member's account, and StockPilot has no record of its own set-up for it. If Casey Member did not do this, contact StockPilot support to recover the account.";
    const calls = h.notify.mock.calls.map((c) => c[0] as { userId: string; type: string; body: string; link: string; organizationId: string });
    expect(calls.map((c) => c.userId).sort()).toEqual(['a1', 'o1']);
    for (const c of calls) {
      expect(c.type).toBe(NOTICE_TYPE);
      expect(c.body).toBe(words);
      expect(c.link).toBe(NOTICE_LINK);
      expect(c.organizationId).toBe(ORG);
    }
    for (const addr of ['owner@example.test', 'admin@example.test']) {
      const [m] = mailsTo(addr);
      expect((m![0] as { text: string }).text).toContain(words);
    }
    expect(mailsTo('member@example.test')).toHaveLength(1); // the person's own mail
    // The member is not told as an admin; staff are never told.
    expect(h.notify.mock.calls.some((c) => (c[0] as { userId: string }).userId === USER)).toBe(false);
  });

  it('a notice row written before a crash does not stop the notices, and is not written twice', async () => {
    const r = recorded();
    h.tables.audit_logs!.push(r, {
      id: markerId(r.id as string, 'notice'),
      organization_id: ORG,
      user_id: USER,
      event: NOTICE_EVENT,
      metadata: {},
    });
    await run();
    expect(notices()).toHaveLength(1);
    expect(h.notify).toHaveBeenCalledTimes(2);
    expect(markers().some((m) => (m.metadata as Row).outcome === 'notified')).toBe(true);
  });

  it('runs again and at once: the notice row and the notices happen once', async () => {
    h.tables.audit_logs!.push(recorded());
    await Promise.all([run(), run()]);
    h.now += 20 * MIN;
    await run();
    expect(notices()).toHaveLength(1);
    expect(h.notify).toHaveBeenCalledTimes(2);
    expect(mailsTo('owner@example.test')).toHaveLength(1);
  });

  it('a row younger than the wait is deferred, not skipped: handled on a later run', async () => {
    h.tables.audit_logs!.push(recorded({ ageMs: WAIT_MS - MIN }));
    await run();
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(notices()).toHaveLength(0);
    // The app's row lands during the wait, then the row is old enough.
    h.tables.audit_logs!.push({ ...appRow(), created_at: new Date(NOW + 2 * MIN).toISOString() });
    h.now += 3 * MIN;
    await run();
    expect(mailsTo('member@example.test')).toHaveLength(1);
    expect(notices()).toHaveLength(0);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('a removed authenticator never starts an admin notice', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    await run();
    expect(notices()).toHaveLength(0);
    expect(mailsTo('owner@example.test')).toHaveLength(0);
  });

  it('an app row that cannot be read defers the notice (no false notice), then it is handled', async () => {
    h.tables.audit_logs!.push(recorded());
    h.failTables.add('organization_members');
    await run();
    expect(notices()).toHaveLength(0);
    expect(h.notify).not.toHaveBeenCalled();
    h.failTables.clear();
    h.tables.audit_logs!.push(appRow());
    await run();
    expect(notices()).toHaveLength(0);
    expect(mailsTo('member@example.test')).toHaveLength(1);
  });

  it('at most ADMIN_CAP owners and admins are told per row', async () => {
    for (let i = 0; i < ADMIN_CAP + 5; i += 1) {
      h.tables.user_profiles!.push({ id: `x${i}`, full_name: `Admin ${i}`, email: `x${i}@example.test`, disabled_at: null });
      h.tables.organization_members!.push({
        organization_id: ORG, user_id: `x${i}`, role: 'admin', accepted_at: 'x', impersonation_expires_at: null, created_at: `9${i}`,
      });
    }
    h.tables.organization_members!.find((m) => m.user_id === 'o1')!.created_at = 'zzz';
    h.tables.audit_logs!.push(recorded());
    await run();
    expect(h.notify.mock.calls.length).toBe(ADMIN_CAP);
    // owners first
    expect(h.notify.mock.calls.some((c) => (c[0] as { userId: string }).userId === 'o1')).toBe(true);
  });
});

describe('failures and bounds', () => {
  it('a mail that fails is recorded and retried on the next run; the job still succeeds', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    h.sendEmail.mockResolvedValueOnce({ ok: false, status: 500 });
    const first = await run();
    expect(first.failed).toBe(1);
    expect(markers()).toHaveLength(0);
    expect(h.report).toHaveBeenCalled();
    h.now += 10 * MIN;
    await run();
    expect(mailsTo('member@example.test')).toHaveLength(2);
    expect(markers()).toHaveLength(1);
    h.now += 10 * MIN;
    await run();
    expect(mailsTo('member@example.test')).toHaveLength(2);
  });

  it('a mail that throws does not throw out of the run', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    h.sendEmail.mockRejectedValue(new Error('provider down'));
    await expect(run()).resolves.toMatchObject({ failed: 1 });
  });

  it('a mail that keeps failing ends after MAX_TRIES and is marked gave_up', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    h.sendEmail.mockResolvedValue({ ok: false, status: 500 });
    for (let i = 0; i < 8; i += 1) {
      await run();
      h.now += 10 * MIN;
    }
    expect(h.sendEmail).toHaveBeenCalledTimes(MAX_TRIES);
    expect(markers().some((m) => (m.metadata as Row).outcome === 'gave_up')).toBe(true);
  });

  it('a limiter that cannot answer sends nothing this run, and the row is handled when it can', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    h.limiterDown = true;
    await run();
    expect(h.sendEmail).not.toHaveBeenCalled();
    h.limiterDown = false;
    await run();
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('an account that no longer exists is marked, nothing sent', async () => {
    delete h.accounts[USER];
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled' }));
    await run();
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(markers().some((m) => (m.metadata as Row).outcome === 'no_account')).toBe(true);
  });

  it('acts on at most ROW_CAP rows per run, oldest first; the rest wait', async () => {
    for (let i = 0; i < ROW_CAP + 5; i += 1) {
      h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled', ageMs: (200 - i) * MIN }));
    }
    const first = await run();
    expect(first.acted).toBe(ROW_CAP);
    expect(h.sendEmail).toHaveBeenCalledTimes(ROW_CAP);
    h.now += 10 * MIN;
    await run();
    expect(h.sendEmail).toHaveBeenCalledTimes(ROW_CAP + 5);
  });

  it('rows already handled do not use up the cap', async () => {
    const old: Row[] = [];
    for (let i = 0; i < 120; i += 1) {
      const r = recorded({ event: 'auth_factor.unenrolled', ageMs: (500 - i) * MIN });
      old.push(r);
      h.tables.audit_logs!.push({
        id: markerId(r.id as string, 'person'),
        organization_id: null,
        user_id: null,
        event: HANDLED_EVENT,
        metadata: { outcome: 'sent' },
      });
    }
    h.tables.audit_logs!.push(...old, recorded({ event: 'auth_factor.unenrolled', ageMs: 8 * MIN }));
    await run();
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('rows older than the window are ignored', async () => {
    h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled', ageMs: LOOKBACK_MS + 5 * MIN }));
    await run();
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(markers()).toHaveLength(0);
  });

  it('stops starting rows when its budget is spent', async () => {
    for (let i = 0; i < 3; i += 1) h.tables.audit_logs!.push(recorded({ event: 'auth_factor.unenrolled', ageMs: (60 - i) * MIN }));
    let t = 0;
    const out = await runAuthenticatorChangeMails({
      now: () => NOW + (t += 30_000),
      budgetMs: 70_000,
      sleep: noSleep,
    });
    expect(out.stoppedAtBudget).toBe(true);
    expect(h.sendEmail.mock.calls.length).toBeLessThan(3);
  });

  it('a marker id is stable, differs by part, and is a uuid', () => {
    const a = markerId('r1', 'person');
    expect(a).toBe(markerId('r1', 'person'));
    expect(a).not.toBe(markerId('r1', 'admin'));
    expect(a).not.toBe(markerId('r2', 'person'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
