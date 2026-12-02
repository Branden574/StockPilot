// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Release S5-R3a: a sign-in whose new-device or new-country alert has its row
 * (sign_in_alerts) also asks the decision module about that sign-in's
 * session (prove_again_new_place), record only. Security invariant: the
 * device and country rows, the alert row, the email, the organizations'
 * webhook event, the security event, the reports and the limiter calls are
 * the same whether the ask succeeds, throws or never settles; the ask is the
 * sign-in's last step, with core's words, that account and session, and the
 * organization left to the decision module (read from the account's current
 * memberships when it runs); nothing is asked when no alert row was written
 * or the sign-in has no session of its own.
 *
 * The admin client is a small in-memory model of the tables. Every id, name
 * and address is made up; mail is a mock.
 */

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  /** `<op>:<table>` refused with this code. */
  refuse: {} as Record<string, string>,
  nextId: 0,
  /** Every step, in order: `<op>:<table>`, `limit:<bucket>`, `email`, `webhook`, `event`, `held`, `report`, `decision`. */
  steps: [] as string[],
  buckets: new Map<string, number>(),
  /** Buckets whose key starts with this cannot answer. */
  downPrefix: null as string | null,
  emails: [] as unknown[],
  webhooks: [] as unknown[],
  events: [] as unknown[],
  held: [] as unknown[],
  reports: [] as unknown[],
  asks: [] as unknown[],
  schedule: 'ok' as 'ok' | 'throw' | 'hang',
}));

const UNIQUE: Record<string, string[]> = {
  user_login_devices: ['user_id', 'device_hash'],
  user_sign_in_countries: ['user_id', 'country'],
};

function table(name: string) {
  const q = {
    op: 'select' as 'select' | 'insert' | 'update' | 'delete',
    head: false,
    payload: null as Row | null,
    tests: [] as Array<(r: Row) => boolean>,
    limit: Infinity,
    returning: false,
  };
  const run = (): { data: unknown; error: unknown; count?: number } => {
    h.steps.push(`${q.op}:${name}`);
    const refused = h.refuse[`${q.op}:${name}`];
    if (refused) return { data: null, error: { code: refused, message: 'refused' } };
    const rows = (h.tables[name] ??= []);
    if (q.op === 'insert') {
      const p = q.payload as Row;
      const key = UNIQUE[name];
      if (key && rows.some((r) => key.every((k) => r[k] === p[k]))) {
        return { data: null, error: { code: '23505', message: 'duplicate key value' } };
      }
      h.nextId += 1;
      const id = `0000aaaa-0000-4000-8000-${String(h.nextId).padStart(12, '0')}`;
      rows.push({ ...p, id });
      return { data: q.returning ? [{ id }] : null, error: null };
    }
    const matched = rows.filter((r) => q.tests.every((t) => t(r)));
    if (q.op === 'update') {
      for (const r of matched) Object.assign(r, q.payload);
      return { data: null, error: null };
    }
    if (q.op === 'delete') {
      h.tables[name] = rows.filter((r) => !matched.includes(r));
      return { data: null, error: null };
    }
    if (q.head) return { data: null, error: null, count: matched.length };
    return { data: matched.slice(0, q.limit).map((r) => ({ ...r })), error: null };
  };
  const b: Record<string, unknown> = {
    select: (_c?: string, o?: { head?: boolean }) => {
      if (q.op === 'select') q.head = o?.head === true;
      else q.returning = true;
      return b;
    },
    insert: (p: Row) => ((q.op = 'insert'), (q.payload = p), b),
    update: (p: Row) => ((q.op = 'update'), (q.payload = p), b),
    delete: () => ((q.op = 'delete'), b),
    eq: (c: string, v: unknown) => (q.tests.push((r) => r[c] === v), b),
    is: (c: string, v: unknown) => (q.tests.push((r) => (r[c] ?? null) === v), b),
    not: (c: string, _op: string, v: unknown) => (q.tests.push((r) => (r[c] ?? null) !== v), b),
    limit: (n: number) => ((q.limit = n), b),
    maybeSingle: async () => {
      const r = run();
      return { data: (r.data as Row[] | null)?.[0] ?? null, error: r.error };
    },
    single: async () => {
      const r = run();
      const list = r.data as Row[] | null;
      if (r.error) return { data: null, error: r.error };
      if (!list || list.length !== 1) return { data: null, error: { code: 'PGRST116' } };
      return { data: list[0], error: null };
    },
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      Promise.resolve().then(run).then(ok, bad),
  };
  return b;
}

vi.mock('@/server/security/auto-response/decide', () => ({
  scheduleAutoResponseDecision: (ask: unknown) => {
    h.asks.push(ask);
    h.steps.push('decision');
    if (h.schedule === 'throw') throw new Error('the scheduler failed');
    if (h.schedule === 'hang') return new Promise(() => undefined) as unknown as void;
  },
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: table }) }));
vi.mock('@/lib/email/login-alert', () => ({
  sendNewDeviceLoginEmail: async (a: unknown) => {
    h.steps.push('email');
    h.emails.push(a);
  },
}));
vi.mock('@/server/services/integration-events', () => ({
  dispatchEvent: async (...a: unknown[]) => {
    h.steps.push('webhook');
    h.webhooks.push(a);
  },
}));
vi.mock('@/lib/error-reporter', () => ({
  reportError: async (_e: unknown, ctx: unknown) => {
    h.steps.push('report');
    h.reports.push(ctx);
  },
}));
vi.mock('@/lib/auth/sign-in-alert-url', () => ({
  signInAlertLinkUrl: ({ alertId }: { alertId: string }) => `https://app.example.test/sign-in-alert?a=${alertId}`,
}));
// The exit-address list (record only) is never loaded here: no list, no answer.
vi.mock('@/server/security/anonymizing-network-list', () => ({
  anonymizingNetworkLookupAfterResponse: vi.fn(async () => 'unknown'),
}));
vi.mock('@/server/security/sign-in-alert-events', () => ({
  recordSignInAlertEvent: async (a: unknown) => {
    h.steps.push('event');
    h.events.push(a);
  },
  recordSignInAlertsHeldEvent: async (a: unknown) => {
    h.steps.push('held');
    h.held.push(a);
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (key: string, limit: number, windowMs: number, mode?: string) => {
    h.steps.push(`limit:${key.split(':')[0]}`);
    if (h.downPrefix && key.startsWith(h.downPrefix)) {
      return mode === 'closed'
        ? { allowed: false, count: limit, resetAt: Date.now() + windowMs, failed: true }
        : { allowed: true, count: 0, resetAt: Date.now() + windowMs, failed: true };
    }
    const count = (h.buckets.get(key) ?? 0) + 1;
    if (count > limit) return { allowed: false, count: limit, resetAt: Date.now() + windowMs };
    h.buckets.set(key, count);
    return { allowed: true, count, resetAt: Date.now() + windowMs };
  },
}));

import {
  NEW_DEVICE_ALERTS_PER_ACCOUNT,
  SIGN_IN_ALERT_ROWS_PER_ACCOUNT,
  TAKE_BACK_RETRY,
  noteLoginDevice,
} from './login-device';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KNOWN_HASH = 'ff'.repeat(20);
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/** An account with one known device, one known country and one organization. */
function reset() {
  h.tables = {
    user_login_devices: [{ id: 'd0', user_id: USER, device_hash: KNOWN_HASH }],
    user_sign_in_countries: [{ user_id: USER, country: 'US' }],
    sign_in_alerts: [],
    organization_members: [
      { user_id: USER, organization_id: ORG, accepted_at: '2026-01-01T00:00:00Z', impersonation_expires_at: null },
    ],
  };
  h.refuse = {};
  h.nextId = 0;
  h.steps = [];
  h.buckets = new Map();
  h.downPrefix = null;
  h.emails = [];
  h.webhooks = [];
  h.events = [];
  h.held = [];
  h.reports = [];
  h.asks = [];
  h.schedule = 'ok';
}

beforeEach(() => {
  TAKE_BACK_RETRY.waitMs = 0;
  reset();
});

function signIn(extra: Partial<Parameters<typeof noteLoginDevice>[0]> = {}) {
  return noteLoginDevice({
    userId: USER,
    email: 'member@example.test',
    userAgent: UA,
    ip: '203.0.113.9',
    place: { country: 'MX', city: 'Tijuana' },
    sessionId: SESSION,
    client: 'web',
    ...extra,
  });
}

/** Everything a sign-in did but the ask, comparable across runs (times taken out). */
function effects() {
  const timeless = (v: unknown) =>
    JSON.parse(
      JSON.stringify(v).replace(/"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/g, '"<time>"'),
    );
  return timeless({
    steps: h.steps.filter((s) => s !== 'decision'),
    tables: h.tables,
    emails: h.emails,
    webhooks: h.webhooks,
    events: h.events,
    held: h.held,
    reports: h.reports,
    buckets: [...h.buckets],
  });
}

describe('a sign-in with a recorded alert asks the decision module about its session', () => {
  it('the same rows, email, webhook, event and reports whether the ask succeeds, throws or never settles', async () => {
    const runs: unknown[] = [];
    for (const mode of ['ok', 'throw', 'hang'] as const) {
      reset();
      h.schedule = mode;
      await expect(signIn()).resolves.toBeUndefined();
      expect(h.asks).toHaveLength(1);
      runs.push(effects());
    }
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
    // The ask did not change what the sign-in reported: nothing.
    expect((runs[0] as { reports: unknown[] }).reports).toEqual([]);
  });

  it("the ask: core's words, the alert row as the signal, that account and session, the organization left to the decision", async () => {
    await signIn();
    const alertId = h.tables.sign_in_alerts?.[0]?.id;
    expect(alertId).toEqual(expect.any(String));
    expect(h.asks).toEqual([
      {
        kind: 'prove_again_new_place',
        signalReason: 'sign_in_new_country',
        signalRef: alertId,
        targetUserId: USER,
        targetSessionId: SESSION,
        organizationFromAccount: true,
        lifeSeconds: 86_400,
      },
    ]);
    expect(h.asks[0]).not.toHaveProperty('targetOrgId');
  });

  it('the signal word: a new device alone is sign_in_new_device; a new country, alone or with a device, is sign_in_new_country', async () => {
    await signIn({ place: { country: 'US', city: null } });
    expect(h.asks).toMatchObject([{ signalReason: 'sign_in_new_device' }]);
    reset();
    h.tables.user_login_devices = [];
    await signIn({ place: null });
    // The account's first device is recorded silently: no alert, no ask.
    expect(h.asks).toEqual([]);
    await signIn({ place: { country: 'MX', city: null } });
    expect(h.asks).toMatchObject([{ signalReason: 'sign_in_new_country' }]);
  });

  it("is the sign-in's last step: after the alert row, the email, the webhook and the security event", async () => {
    await signIn();
    expect(h.steps.at(-1)).toBe('decision');
    for (const step of ['insert:sign_in_alerts', 'email', 'webhook', 'event']) {
      expect(h.steps.indexOf(step), step).toBeGreaterThanOrEqual(0);
    }
    expect(h.steps.filter((s) => s === 'decision')).toHaveLength(1);
  });

  it('an email held by its count, with the row written: the alert is recorded, so it is asked', async () => {
    h.buckets.set(`new-device-alert:user:${USER}`, NEW_DEVICE_ALERTS_PER_ACCOUNT);
    await signIn();
    expect(h.emails).toEqual([]);
    expect(h.tables.sign_in_alerts).toHaveLength(1);
    expect(h.asks).toHaveLength(1);
  });
});

describe('nothing is asked unless the alert has its row and the sign-in its session', () => {
  it('a known device from a known country: no alert, no ask', async () => {
    await signIn({ place: { country: 'US', city: null } });
    h.asks = [];
    h.tables.sign_in_alerts = [];
    await signIn({ place: { country: 'US', city: null } });
    expect(h.tables.sign_in_alerts).toEqual([]);
    expect(h.asks).toEqual([]);
  });

  it('no session id, or one that is not a uuid: the alert as before, no ask', async () => {
    await signIn({ sessionId: null });
    await signIn({ sessionId: 'not-a-session', userAgent: `${UA} other` });
    expect(h.tables.sign_in_alerts).toHaveLength(2);
    expect(h.asks).toEqual([]);
  });

  it('no email address: nothing alerted, no ask', async () => {
    await signIn({ email: null });
    expect(h.asks).toEqual([]);
  });

  it('the alert row could not be written: the email goes without its link, no ask', async () => {
    h.refuse['insert:sign_in_alerts'] = '57014';
    await signIn();
    expect(h.emails).toHaveLength(1);
    expect(h.asks).toEqual([]);
  });

  it('over the ceiling on alert rows, or a count that cannot answer: nothing written, no ask', async () => {
    h.buckets.set(`sign-in-alert-rows:user:${USER}`, SIGN_IN_ALERT_ROWS_PER_ACCOUNT);
    await signIn();
    expect(h.held).toHaveLength(1);
    expect(h.asks).toEqual([]);
    reset();
    h.downPrefix = 'new-device-alert:';
    await signIn();
    expect(h.tables.sign_in_alerts).toEqual([]);
    expect(h.asks).toEqual([]);
  });
});
