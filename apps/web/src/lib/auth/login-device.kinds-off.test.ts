// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
} from '@stockpilot/core';

/**
 * Release S5-R3a, the cost with every kind off. Security invariant: a sign-in
 * that records a new-device or new-country alert, with the real decision
 * module behind it, makes exactly the database calls it made before this
 * release while it runs (the decision is only handed to after()); after the
 * response the decision costs at most one kinds read on an instance in
 * AUTO_RESPONSE_KINDS_CACHE_MS, shared by every decision then, and nothing
 * else: no account read, no membership read, no decision call.
 *
 * The admin client is a small in-memory model that counts every call.
 */

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  nextId: 0,
  /** Every database call, in order: `<op>:<table>`, `rpc:<name>`, `auth:<method>`. */
  calls: [] as string[],
  /** What after() was handed, to run as the response ends. */
  afterWork: [] as Array<() => unknown>,
  kindsAnswer: null as unknown,
}));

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
    h.calls.push(`${q.op}:${name}`);
    const rows = (h.tables[name] ??= []);
    if (q.op === 'insert') {
      const p = q.payload as Row;
      if (rows.some((r) => r.user_id === p.user_id && (r.device_hash ?? r.country) === (p.device_hash ?? p.country) && name !== 'sign_in_alerts')) {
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
    order: () => b,
    limit: (n: number) => ((q.limit = n), b),
    abortSignal: () => b,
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

vi.mock('next/server', () => ({
  after: (work: () => unknown) => {
    h.afterWork.push(work);
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: table,
    rpc: (name: string) => ({
      abortSignal: async () => {
        h.calls.push(`rpc:${name}`);
        if (name === 'platform_auto_response_kinds_read') return { data: h.kindsAnswer, error: null };
        return { data: null, error: { code: 'XX000', message: 'not modelled' } };
      },
    }),
    auth: {
      admin: {
        getUserById: async () => {
          h.calls.push('auth:getUserById');
          return { data: { user: null }, error: { status: 500 } };
        },
      },
    },
  }),
}));
vi.mock('@/lib/email/login-alert', () => ({ sendNewDeviceLoginEmail: async () => undefined }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: async () => undefined }));
vi.mock('@/lib/error-reporter', () => ({ reportError: async () => undefined }));
vi.mock('@/lib/auth/sign-in-alert-url', () => ({
  signInAlertLinkUrl: () => 'https://app.example.test/sign-in-alert',
}));
// The exit-address list (record only) is never loaded here: no list, no answer.
vi.mock('@/server/security/anonymizing-network-list', () => ({
  anonymizingNetworkLookupAfterResponse: vi.fn(async () => 'unknown'),
}));
vi.mock('@/server/security/sign-in-alert-events', () => ({
  recordSignInAlertEvent: async () => undefined,
  recordSignInAlertsHeldEvent: async () => undefined,
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (_key: string, limit: number, windowMs: number) => ({
    allowed: true,
    count: 1,
    limit,
    resetAt: Date.now() + windowMs,
  }),
}));

import {
  AUTO_RESPONSE_KINDS_CACHE_MS,
  __resetAutoResponseDecideForTests,
} from '@/server/security/auto-response/decide';

import { noteLoginDevice } from './login-device';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** The database calls of this sign-in before release S5-R3a: new device, new country, one organization. */
const SIGN_IN_OWN_CALLS = [
  'select:user_login_devices',
  'select:user_login_devices',
  'insert:user_login_devices',
  'insert:user_sign_in_countries',
  'select:user_sign_in_countries',
  'insert:sign_in_alerts',
  'select:organization_members',
];

function allOff() {
  return {
    refused: null,
    generated_at: new Date().toISOString(),
    cluster_epoch: '7000000000000000001:1',
    state: {
      all_off: false,
      all_off_at: null,
      all_off_via: null,
      all_off_released_at: null,
      caps: { ...AUTO_RESPONSE_STATE_CAP_DEFAULTS },
      last_sweep_at: null,
    },
    kinds: AUTO_RESPONSE_KINDS.map((kind) => ({
      kind,
      mode: 'off',
      mode_changed_at: null,
      mode_changed_by: null,
      mode_change_id: null,
      mode_signature: null,
      mode_epoch: null,
      signed_payload: null,
      review_ref: null,
      record_only_since: null,
      tripped_at: null,
      tripped_cap: null,
      runaway_at: null,
      caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind] },
    })),
  };
}

function reset() {
  h.tables = {
    user_login_devices: [{ id: 'd0', user_id: USER, device_hash: 'ff'.repeat(20) }],
    user_sign_in_countries: [{ user_id: USER, country: 'US' }],
    sign_in_alerts: [],
    organization_members: [
      { user_id: USER, organization_id: ORG, accepted_at: '2026-01-01T00:00:00Z', impersonation_expires_at: null },
    ],
  };
  h.nextId = 0;
  h.calls = [];
  h.afterWork = [];
}

beforeEach(() => {
  __resetAutoResponseDecideForTests();
  reset();
  h.kindsAnswer = allOff();
});

function signIn(userAgent: string) {
  return noteLoginDevice({
    userId: USER,
    email: 'member@example.test',
    userAgent,
    ip: '203.0.113.9',
    place: { country: 'MX', city: null },
    sessionId: SESSION,
    client: 'web',
  });
}

/** The response ends: what was handed to after() runs. */
async function responseEnds(): Promise<unknown[]> {
  const work = h.afterWork;
  h.afterWork = [];
  return Promise.all(work.map((w) => w()));
}

describe('every kind off: a sign-in gains no database call', () => {
  it("the sign-in's own calls are exactly as before; the decision waits for the response's end", async () => {
    await signIn('Browser one');
    expect(h.calls).toEqual(SIGN_IN_OWN_CALLS);
    expect(h.afterWork).toHaveLength(1);
  });

  it('after the response, a cold instance reads the kinds once, and nothing else', async () => {
    await signIn('Browser one');
    h.calls = [];
    expect(await responseEnds()).toEqual([{ status: 'not_asked', why: 'kind_off' }]);
    expect(h.calls).toEqual(['rpc:platform_auto_response_kinds_read']);
  });

  it('a sign-in within the kept time costs no call at all, before or after the response', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-03T00:00:00.000Z'));
      await signIn('Browser one');
      await responseEnds();
      reset();
      vi.setSystemTime(new Date(Date.now() + AUTO_RESPONSE_KINDS_CACHE_MS - 1));
      await signIn('Browser two');
      expect(h.calls).toEqual(SIGN_IN_OWN_CALLS);
      h.calls = [];
      expect(await responseEnds()).toEqual([{ status: 'not_asked', why: 'kind_off' }]);
      expect(h.calls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('many sign-ins ending together on a cold instance share one kinds read', async () => {
    // Five new devices, each alerted and each handing one decision to after().
    for (const name of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) await signIn(`Browser ${name}`);
    expect(h.tables.sign_in_alerts).toHaveLength(5);
    expect(h.calls.filter((c) => c.startsWith('rpc:') || c.startsWith('auth:'))).toEqual([]);
    h.calls = [];
    const decisions = await responseEnds();
    expect(decisions).toEqual(Array(5).fill({ status: 'not_asked', why: 'kind_off' }));
    expect(h.calls).toEqual(['rpc:platform_auto_response_kinds_read']);
  });
});
