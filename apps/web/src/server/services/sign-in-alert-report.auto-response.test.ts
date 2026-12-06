// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Release S5-R3a: the member's own "This was not me" report, when it is the
 * press that marks the alert, also asks the decision module twice about that
 * account (hold_invites_after_not_me and require_code_after_not_me), record
 * only. Security invariant: the answer, the sign-out, the mark, the
 * forgetting, every notice, email, audit row and security event are the same
 * whether the asks succeed, throw or never settle; the asks are the report's
 * last step, with core's words, the account only (the decision reads the
 * organization from the account's current memberships when it runs, never
 * from the alert or the caller); nothing is asked for an alert already
 * reported or a report that failed.
 *
 * The admin client is a small in-memory model of the tables. Every id, name
 * and address is made up; mail is a mock.
 */

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  failures: {} as Record<string, Partial<Record<'select' | 'update' | 'delete', 'throw' | object>>>,
  order: [] as string[],
  revokeOk: true,
  revoked: [] as unknown[],
  memberEmails: [] as unknown[],
  adminEmails: [] as unknown[],
  notices: [] as unknown[],
  auditRows: [] as unknown[],
  events: [] as unknown[],
  reports: [] as unknown[],
  asks: [] as unknown[],
  schedule: 'ok' as 'ok' | 'throw' | 'hang',
}));

function builder(table: string) {
  const s = {
    op: 'select' as 'select' | 'update' | 'delete',
    tests: [] as Array<(r: Row) => boolean>,
    patch: undefined as Row | undefined,
    limit: undefined as number | undefined,
    offset: 0,
    returning: false,
  };
  const run = () => {
    h.order.push(`${s.op}:${table}`);
    const failure = h.failures[table]?.[s.op];
    if (failure === 'throw') throw new Error(`${s.op} on ${table} threw`);
    if (failure) return { data: null, error: failure };
    const rows = (h.tables[table] ??= []);
    const matched = rows.filter((r) => s.tests.every((t) => t(r)));
    if (s.op === 'update') {
      for (const r of matched) Object.assign(r, s.patch);
      return { data: s.returning ? matched.map((r) => ({ id: r.id })) : null, error: null };
    }
    if (s.op === 'delete') {
      h.tables[table] = rows.filter((r) => !matched.includes(r));
      return { data: null, error: null };
    }
    let out = matched.map((r) => ({ ...r }));
    if (s.limit !== undefined) out = out.slice(s.offset, s.limit);
    return { data: out, error: null };
  };
  const b: Record<string, unknown> = {
    select: () => {
      if (s.op !== 'select') s.returning = true;
      return b;
    },
    update: (patch: Row) => ((s.op = 'update'), (s.patch = patch), b),
    delete: () => ((s.op = 'delete'), b),
    eq: (c: string, v: unknown) => (s.tests.push((r) => r[c] === v), b),
    neq: (c: string, v: unknown) => (s.tests.push((r) => r[c] !== v), b),
    in: (c: string, vs: unknown[]) => (s.tests.push((r) => vs.includes(r[c])), b),
    not: (c: string) => (s.tests.push((r) => r[c] !== null && r[c] !== undefined), b),
    is: (c: string) => (s.tests.push((r) => r[c] === null || r[c] === undefined), b),
    order: () => b,
    limit: (n: number) => ((s.limit = n), b),
    range: (from: number, to: number) => ((s.limit = to + 1), (s.offset = from), b),
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      Promise.resolve().then(run).then(ok, bad),
  };
  return b;
}

vi.mock('@/server/security/auto-response/decide', () => ({
  scheduleAutoResponseDecision: (ask: unknown) => {
    h.asks.push(ask);
    h.order.push('decision');
    if (h.schedule === 'throw') throw new Error('the scheduler failed');
    if (h.schedule === 'hang') return new Promise(() => undefined) as unknown as void;
  },
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: builder }) }));
vi.mock('@/server/services/platform/sessions', () => ({
  revokeAllSessionsForUser: async (userId: string) => {
    h.order.push('revoke');
    h.revoked.push(userId);
    return { ok: h.revokeOk, sessionIds: h.revokeOk ? ['s1'] : [] };
  },
}));
vi.mock('@/lib/email/login-alert', () => ({
  SIGN_IN_ALERTS_LIST_PATH: '/dashboard/settings/security/sign-ins',
  sendSignedOutEverywhereEmail: async (a: unknown) => {
    h.order.push('email:member');
    h.memberEmails.push(a);
    return { ok: true, id: 'dryrun' };
  },
  sendSignInReportedEmail: async (a: unknown) => {
    h.order.push('email:admin');
    h.adminEmails.push(a);
    return { ok: true, id: 'dryrun' };
  },
}));
vi.mock('@/server/services/notifications', () => ({
  createNotification: async (a: unknown) => {
    h.order.push('notify');
    h.notices.push(a);
    return 'n1';
  },
}));
vi.mock('@/server/services/audit', () => ({
  insertAuditRowReported: async (row: unknown) => {
    h.order.push('audit');
    h.auditRows.push(row);
    return true;
  },
}));
vi.mock('@/server/security/sign-in-alert-events', () => ({
  recordSignInAlertEvent: async (a: unknown) => {
    h.order.push('event');
    h.events.push(a);
  },
}));
vi.mock('@/lib/error-reporter', () => ({
  reportError: async (_e: unknown, ctx: unknown) => {
    h.order.push('report');
    h.reports.push(ctx);
  },
}));

import {
  FORGET_RETRY,
  readSignInAlert,
  reportSignInAlertNotMe,
  type SignInAlertRecord,
} from './sign-in-alert-report';

const MEMBER = '11111111-1111-4111-8111-111111111111';
const OWNER_A = '22222222-2222-4222-8222-222222222222';
const ADMIN_B = '33333333-3333-4333-8333-333333333333';
const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ALERT = 'a1e27000-0000-4000-8000-000000000001';
const HASH = 'ab'.repeat(20);
const AUDIT_FROM = { ip: '203.0.113.9', userAgent: 'Mozilla/5.0 (Macintosh) Safari/605.1.15' };

function member(user_id: string, organization_id: string, role: string): Row {
  return { user_id, organization_id, role, accepted_at: '2026-01-01T00:00:00Z', impersonation_expires_at: null };
}

function reset(status = 'open') {
  h.tables = {
    sign_in_alerts: [
      {
        id: ALERT,
        user_id: MEMBER,
        session_id: null,
        new_device: true,
        new_country: false,
        client: 'web',
        device_label: 'Work laptop',
        device_family: 'Chrome on macOS',
        device_hash: HASH,
        country: 'MX',
        city: 'Tijuana',
        status,
        resolved_at: null,
        created_at: '2026-11-20T15:30:00.000Z',
      },
    ],
    user_login_devices: [{ user_id: MEMBER, device_hash: HASH }],
    user_sign_in_countries: [{ user_id: MEMBER, country: 'MX' }],
    organization_members: [
      member(MEMBER, ORG_A, 'staff'),
      member(MEMBER, ORG_B, 'staff'),
      member(OWNER_A, ORG_A, 'owner'),
      member(ADMIN_B, ORG_B, 'admin'),
    ],
    user_profiles: [
      { id: MEMBER, full_name: 'Avery Example', email: 'member@example.test', disabled_at: null },
      { id: OWNER_A, full_name: 'Jordan Owner', email: 'owner@example.test', disabled_at: null },
      { id: ADMIN_B, full_name: 'Morgan Admin', email: 'adminb@example.test', disabled_at: null },
    ],
    organizations: [
      { id: ORG_A, name: 'Example School' },
      { id: ORG_B, name: 'Example Warehouse' },
    ],
  };
  h.failures = {};
  h.order = [];
  h.revokeOk = true;
  h.revoked = [];
  h.memberEmails = [];
  h.adminEmails = [];
  h.notices = [];
  h.auditRows = [];
  h.events = [];
  h.reports = [];
  h.asks = [];
  h.schedule = 'ok';
}

beforeEach(() => {
  FORGET_RETRY.waitMs = 0;
  reset();
});

async function readAlert(): Promise<SignInAlertRecord> {
  const read = await readSignInAlert(ALERT);
  if (read.kind !== 'found') throw new Error(`alert not found: ${read.kind}`);
  return read.alert;
}

async function report() {
  const alert = await readAlert();
  h.order = [];
  return reportSignInAlertNotMe({ alert, via: 'link', auditFrom: AUDIT_FROM });
}

/** Everything a report did but the asks, comparable across runs (times taken out). */
function effects(answer: unknown) {
  const timeless = (v: unknown) =>
    JSON.parse(
      JSON.stringify(v).replace(/"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z"/g, '"<time>"'),
    );
  return timeless({
    answer,
    order: h.order.filter((s) => s !== 'decision'),
    tables: h.tables,
    revoked: h.revoked,
    memberEmails: h.memberEmails,
    adminEmails: h.adminEmails,
    notices: h.notices,
    auditRows: h.auditRows,
    events: h.events,
    reports: h.reports,
  });
}

describe("the member's report asks the decision module about that account", () => {
  it('the same answer and side effects whether the asks succeed, throw or never settle', async () => {
    const runs: unknown[] = [];
    for (const mode of ['ok', 'throw', 'hang'] as const) {
      reset();
      h.schedule = mode;
      const answer = await report();
      expect(answer).toEqual({ outcome: 'done', adminsTold: true });
      expect(h.asks).toHaveLength(2);
      runs.push(effects(answer));
    }
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
  });

  it("the asks: core's words, the alert as the signal, the account only, the organization read when the decision runs", async () => {
    await report();
    expect(h.asks).toEqual([
      {
        kind: 'hold_invites_after_not_me',
        signalReason: 'sign_in_not_me',
        signalRef: ALERT,
        targetUserId: MEMBER,
        organizationFromAccount: true,
        lifeSeconds: 604_800,
      },
      {
        kind: 'require_code_after_not_me',
        signalReason: 'sign_in_not_me',
        signalRef: ALERT,
        targetUserId: MEMBER,
        organizationFromAccount: true,
        lifeSeconds: 604_800,
      },
    ]);
    for (const ask of h.asks as Row[]) expect(ask).not.toHaveProperty('targetOrgId');
  });

  it("is the report's last step: after the sign-out, the mark, the forgetting, every notice, email, audit row and event", async () => {
    await report();
    const first = h.order.indexOf('decision');
    expect(first).toBe(h.order.length - 2);
    expect(h.order.at(-1)).toBe('decision');
    for (const step of ['revoke', 'update:sign_in_alerts', 'delete:user_login_devices', 'notify', 'email:member', 'email:admin', 'audit', 'event']) {
      expect(h.order.indexOf(step), step).toBeGreaterThanOrEqual(0);
      expect(h.order.lastIndexOf(step), step).toBeLessThan(first);
    }
  });

  it('telling the organizations threw: the report is still done and still asks, last', async () => {
    h.failures.organization_members = { select: 'throw' };
    const answer = await report();
    expect(answer).toMatchObject({ outcome: 'done' });
    expect(h.asks).toHaveLength(2);
    expect(h.order.at(-1)).toBe('decision');
  });
});

describe('nothing is asked unless this press marked the alert', () => {
  it('an alert already reported', async () => {
    reset('not_me');
    expect(await report()).toEqual({ outcome: 'already_reported' });
    expect(h.asks).toEqual([]);
  });

  it('another press marked it first (the mark changed nothing)', async () => {
    const alert = await readAlert();
    (h.tables.sign_in_alerts?.[0] as Row).status = 'not_me';
    expect(await reportSignInAlertNotMe({ alert, via: 'link', auditFrom: AUDIT_FROM })).toEqual({
      outcome: 'already_reported',
    });
    expect(h.asks).toEqual([]);
  });

  it('the sign-out failed', async () => {
    h.revokeOk = false;
    expect(await report()).toEqual({ outcome: 'failed' });
    expect(h.asks).toEqual([]);
  });

  it('the mark could not be written', async () => {
    h.failures.sign_in_alerts = { update: { code: '57014', message: 'timeout' } };
    expect(await report()).toEqual({ outcome: 'failed' });
    expect(h.asks).toEqual([]);
  });
});
