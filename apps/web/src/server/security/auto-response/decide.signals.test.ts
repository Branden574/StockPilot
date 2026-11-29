// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
  type AutoResponseKind,
} from '@stockpilot/core';

/**
 * Release S5-R3a: the decision module as the first detectors use it, against
 * a database double that counts every call. Security invariant: with every
 * kind off a detector's decision costs at most one kinds read on an instance
 * in AUTO_RESPONSE_KINDS_CACHE_MS and nothing else (no account read, no
 * decision, no membership or restore point read); a kind in record only is
 * asked of the database with exactly core's words and the platform admin's
 * exemption answered first; the account's organization is read from its
 * current memberships, never taken from the detector; and every read that
 * fails ends in "not asked".
 */

type Answer = { data: unknown; error: unknown };
type Filter = { op: 'eq' | 'is' | 'not_is' | 'lt'; column: string; value: unknown };
interface Query {
  table: string;
  columns: string;
  filters: Filter[];
  order: Array<{ column: string; ascending: boolean }>;
  limit: number;
}

const h = vi.hoisted(() => {
  const s = {
    allowlist: 'admin@example.test' as string | undefined,
    rpc: vi.fn<(name: string, args: unknown) => Promise<Answer>>(),
    getUserById: vi.fn<(id: string) => Promise<Answer>>(),
    reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
    after: vi.fn(),
    isArmed: vi.fn(() => false),
    env: {} as Record<string, unknown>,
    /** Every call the module made, in order: `rpc:<name>`, `auth:getUserById`, `from:<table>`. */
    calls: [] as string[],
    queries: [] as Query[],
    tables: {} as Record<string, Array<Record<string, unknown>>>,
    /** How many database clients were built. */
    built: 0,
    /** A table whose read fails. */
    failTable: null as string | null,
  };
  Object.defineProperty(s.env, 'CRON_SECRET', { get: () => 'test-only-cron-secret-0123456789' });
  Object.defineProperty(s.env, 'STOCKPILOT_PLATFORM_ADMIN_EMAILS', { get: () => s.allowlist });
  return s;
});

/** A select on an in-memory table, with the filters, order and limit the module asks for. */
function tableRead(table: string) {
  const q: Query = { table, columns: '', filters: [], order: [], limit: Infinity };
  h.queries.push(q);
  h.calls.push(`from:${table}`);
  const b = {
    select: (columns: string) => ((q.columns = columns), b),
    eq: (column: string, value: unknown) => (q.filters.push({ op: 'eq', column, value }), b),
    is: (column: string, value: unknown) => (q.filters.push({ op: 'is', column, value }), b),
    not: (column: string, op: string, value: unknown) => {
      expect(op).toBe('is');
      q.filters.push({ op: 'not_is', column, value });
      return b;
    },
    lt: (column: string, value: unknown) => (q.filters.push({ op: 'lt', column, value }), b),
    order: (column: string, o: { ascending: boolean }) => (
      q.order.push({ column, ascending: o.ascending }),
      b
    ),
    limit: (n: number) => ((q.limit = n), b),
    abortSignal: async (): Promise<Answer> => {
      if (h.failTable === table) return { data: null, error: { code: '57014' } };
      let rows = (h.tables[table] ?? []).filter((r) =>
        q.filters.every((f) =>
          f.op === 'eq'
            ? r[f.column] === f.value
            : f.op === 'is'
              ? (r[f.column] ?? null) === f.value
              : f.op === 'not_is'
                ? (r[f.column] ?? null) !== f.value
                : String(r[f.column]) < String(f.value),
        ),
      );
      for (const o of [...q.order].reverse()) {
        rows = [...rows].sort((a, z) => {
          const x = String(a[o.column]);
          const y = String(z[o.column]);
          return (x < y ? -1 : x > y ? 1 : 0) * (o.ascending ? 1 : -1);
        });
      }
      const columns = q.columns.split(',').map((c) => c.trim());
      return {
        data: rows
          .slice(0, q.limit)
          .map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null]))),
        error: null,
      };
    },
  };
  return b;
}

vi.mock('next/server', () => ({ after: h.after }));
vi.mock('@/lib/env', () => ({
  get env() {
    return h.env;
  },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    h.built += 1;
    return {
      rpc: (name: string, args?: unknown) => ({
        abortSignal: () => {
          h.calls.push(`rpc:${name}`);
          return h.rpc(name, args);
        },
      }),
      auth: {
        admin: {
          getUserById: (id: string) => {
            h.calls.push('auth:getUserById');
            return h.getUserById(id);
          },
        },
      },
      from: tableRead,
    };
  },
}));
vi.mock('./armed', () => ({ isArmed: h.isArmed }));

import {
  AUTO_RESPONSE_KINDS_CACHE_MS,
  __resetAutoResponseDecideForTests,
  scheduleAutoResponseDecision,
  type AutoResponseDecision,
  type AutoResponseDetectorAsk,
} from './decide';

/** One decision as a detector gets it: scheduled, then the work handed to after() run here. */
async function decided(ask: AutoResponseDetectorAsk): Promise<AutoResponseDecision> {
  const before = h.after.mock.calls.length;
  scheduleAutoResponseDecision(ask);
  const work = h.after.mock.calls[before]?.[0] as (() => Promise<AutoResponseDecision>) | undefined;
  if (work === undefined) throw new Error('the decision was not handed to after()');
  return work();
}

/* ── tiny made-up data ── */
const USER = '00000000-0000-4000-8000-000000000001';
const SESSION = '00000000-0000-4000-8000-000000000003';
const ALERT = '00000000-0000-4000-8000-000000000005';
const RESPONSE = '00000000-0000-4000-8000-000000000008';
const ORG_A = '0a000000-0000-4000-8000-00000000000a';
const ORG_B = '0b000000-0000-4000-8000-00000000000b';
const ORG_C = '0c000000-0000-4000-8000-00000000000c';
const POINT_OLD = '0d000000-0000-4000-8000-0000000000d1';
const POINT_NEW = '0d000000-0000-4000-8000-0000000000d2';
const POINT_DURING = '0d000000-0000-4000-8000-0000000000d3';
const VERIFIED = { id: '00000000-0000-4000-8000-000000000009', status: 'verified' };
const MINUTE = (reason: string) => `${reason}|${new Date().toISOString().slice(0, 16)}Z`;

/** Each detector's ask, exactly as its call site builds it (their own tests pin that). */
const ASKS: Record<Exclude<AutoResponseKind, 'slow_public_source'>, () => AutoResponseDetectorAsk> =
  {
    end_unexplained_session: () => ({
      kind: 'end_unexplained_session',
      signalReason: 'passkey_unexplained_sign_in',
      signalRef: MINUTE('passkey_unexplained_sign_in'),
      targetUserId: USER,
      targetSessionId: SESSION,
      lifeSeconds: 0,
    }),
    prove_again_new_place: () => ({
      kind: 'prove_again_new_place',
      signalReason: 'sign_in_new_device',
      signalRef: ALERT,
      targetUserId: USER,
      targetSessionId: SESSION,
      organizationFromAccount: true,
      lifeSeconds: 86_400,
    }),
    prove_again_export_burst: () => ({
      kind: 'prove_again_export_burst',
      signalReason: 'security.export_rate_limited',
      signalRef: MINUTE('security.export_rate_limited'),
      targetUserId: USER,
      targetOrgId: ORG_A,
      lifeSeconds: 3_600,
    }),
    keep_restore_point: () => ({
      kind: 'keep_restore_point',
      signalReason: 'mass_mutation',
      signalRef: MINUTE('mass_mutation'),
      targetOrgId: ORG_A,
      restorePointBefore: '2026-01-02T12:00:00.000Z',
      lifeSeconds: 2_592_000,
    }),
    pause_auto_delete: () => ({
      kind: 'pause_auto_delete',
      signalReason: 'mass_mutation',
      signalRef: MINUTE('mass_mutation'),
      targetOrgId: ORG_A,
      lifeSeconds: 604_800,
    }),
    hold_invites_after_not_me: () => ({
      kind: 'hold_invites_after_not_me',
      signalReason: 'sign_in_not_me',
      signalRef: ALERT,
      targetUserId: USER,
      organizationFromAccount: true,
      lifeSeconds: 604_800,
    }),
    require_code_after_not_me: () => ({
      kind: 'require_code_after_not_me',
      signalReason: 'sign_in_not_me',
      signalRef: ALERT,
      targetUserId: USER,
      organizationFromAccount: true,
      lifeSeconds: 604_800,
    }),
  };
const WIRED = Object.keys(ASKS) as Array<keyof typeof ASKS>;

function kindsRead(mode: (k: AutoResponseKind) => 'off' | 'record_only') {
  return {
    refused: null,
    generated_at: '2026-01-03T00:00:00.000Z',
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
      mode: mode(kind),
      mode_changed_at: null,
      mode_changed_by: null,
      mode_change_id: null,
      mode_signature: null,
      mode_epoch: null,
      signed_payload: null,
      review_ref: null,
      record_only_since: mode(kind) === 'off' ? null : '2026-01-01T00:00:00.000Z',
      tripped_at: null,
      tripped_cap: null,
      runaway_at: null,
      caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind] },
    })),
  };
}
const ALL_OFF = kindsRead(() => 'off');
const ALL_RECORD_ONLY = kindsRead(() => 'record_only');

function answer(outcome: 'would_have' | 'skipped', whyNot: string) {
  return {
    refused: null,
    response_id: RESPONSE,
    outcome,
    why_not: whyNot,
    expires_at: '2026-01-03T01:00:00.000Z',
    took_slot: outcome === 'would_have',
    tripped: null,
    runaway: false,
    written: true,
    overflow: false,
    mode: 'record_only',
    shadow: outcome === 'would_have',
  };
}

const ok = (data: unknown): Promise<Answer> => Promise.resolve({ data, error: null });
const fail = (code: string): Promise<Answer> =>
  Promise.resolve({ data: null, error: { code, message: 'database text that must not travel' } });

/** The database's functions: each one's answers in turn (the last one repeats). */
function database(answers: Record<string, Array<() => Promise<Answer>>>) {
  const used: Record<string, number> = {};
  h.rpc.mockImplementation((name) => {
    const list = answers[name];
    if (!list) return fail('PGRST202');
    const i = used[name] ?? 0;
    used[name] = i + 1;
    return list[Math.min(i, list.length - 1)]!();
  });
}

function decideArgs() {
  return h.rpc.mock.calls
    .filter(([n]) => n === 'platform_auto_response_decide')
    .map(
      ([, a]) =>
        a as {
          p_ask: Record<string, unknown>;
          p_web: Record<string, unknown>;
          p_admin_emails: unknown;
        },
    );
}

function member(organization: string, created: string, extra: Record<string, unknown> = {}) {
  return {
    id: `membership-${organization}`,
    user_id: USER,
    organization_id: organization,
    created_at: created,
    accepted_at: created,
    impersonation_expires_at: null,
    ...extra,
  };
}

beforeEach(() => {
  __resetAutoResponseDecideForTests();
  h.rpc.mockReset();
  h.getUserById.mockReset();
  h.getUserById.mockImplementation(() =>
    ok({ user: { id: USER, email: 'someone@example.test', factors: [VERIFIED] } }),
  );
  h.reportError.mockClear();
  h.after.mockReset();
  h.isArmed.mockReset();
  h.isArmed.mockReturnValue(false);
  h.allowlist = 'admin@example.test';
  h.calls = [];
  h.built = 0;
  h.queries = [];
  h.failTable = null;
  h.tables = {
    user_profiles: [{ id: USER, default_organization_id: null }],
    organization_members: [member(ORG_A, '2025-01-01T00:00:00Z')],
    restore_points: [
      { id: POINT_OLD, organization_id: ORG_A, created_at: '2026-01-01T00:00:00Z' },
      { id: POINT_NEW, organization_id: ORG_A, created_at: '2026-01-02T11:00:00Z' },
      { id: POINT_DURING, organization_id: ORG_A, created_at: '2026-01-02T12:30:00Z' },
      { id: '0e000000-0000-4000-8000-0000000000e1', organization_id: ORG_B, created_at: '2026-01-02T11:30:00Z' },
    ],
  };
});

describe('every kind off: a decision costs no database work beyond one kept kinds read', () => {
  it.each(WIRED)('%s: one kinds read, then nothing; the database is not asked', async (kind) => {
    database({ platform_auto_response_kinds_read: [() => ok(ALL_OFF)] });
    expect(await decided(ASKS[kind]())).toEqual({ status: 'not_asked', why: 'kind_off' });
    expect(h.calls).toEqual(['rpc:platform_auto_response_kinds_read']);
  });

  it('a sign-in within the kept time costs nothing at all, for every detector at once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-03T00:00:00.000Z'));
      database({ platform_auto_response_kinds_read: [() => ok(ALL_OFF)] });
      await decided(ASKS.prove_again_new_place());
      expect(h.calls).toEqual(['rpc:platform_auto_response_kinds_read']);
      h.calls = [];
      vi.setSystemTime(new Date(Date.now() + AUTO_RESPONSE_KINDS_CACHE_MS - 1));
      for (const kind of WIRED) await decided(ASKS[kind]());
      await decided(ASKS.prove_again_new_place());
      // Not one call: no kinds read, no account read, no decision, no table read.
      expect(h.calls).toEqual([]);
      // Past the kept time: one read again, and only one.
      vi.setSystemTime(new Date(Date.now() + 2));
      await decided(ASKS.prove_again_new_place());
      await decided(ASKS.prove_again_new_place());
      expect(h.calls).toEqual(['rpc:platform_auto_response_kinds_read']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a kept answer that is fresh and off builds no database client at all', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-03T00:00:00.000Z'));
      database({ platform_auto_response_kinds_read: [() => ok(ALL_OFF)] });
      await decided(ASKS.prove_again_new_place());
      // The first decision had to read, so it built the one client it used.
      expect(h.built).toBe(1);
      h.built = 0;
      h.calls = [];
      vi.setSystemTime(new Date(Date.now() + AUTO_RESPONSE_KINDS_CACHE_MS - 1));
      for (const kind of WIRED) {
        expect(await decided(ASKS[kind]())).toEqual({ status: 'not_asked', why: 'kind_off' });
      }
      expect(h.built).toBe(0);
      expect(h.calls).toEqual([]);
      // Once the kept answer is stale, a client is built to read again.
      vi.setSystemTime(new Date(Date.now() + 2));
      await decided(ASKS.prove_again_new_place());
      expect(h.built).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('decisions that start together share one kinds read', async () => {
    let release: (a: Answer) => void = () => undefined;
    h.rpc.mockImplementation(() => new Promise<Answer>((r) => (release = r)));
    const all = Promise.all(WIRED.map((k) => decided(ASKS[k]())));
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    release({ data: ALL_OFF, error: null });
    expect((await all).every((d) => d.status === 'not_asked')).toBe(true);
    expect(h.calls).toEqual(['rpc:platform_auto_response_kinds_read']);
  });

  it('kinds that cannot be read: not asked, and not read again for the kept time', async () => {
    database({ platform_auto_response_kinds_read: [() => fail('57014')] });
    expect(await decided(ASKS.prove_again_new_place())).toEqual({
      status: 'not_asked',
      why: 'kinds_unreadable',
    });
    await decided(ASKS.require_code_after_not_me());
    expect(h.calls).toEqual(['rpc:platform_auto_response_kinds_read']);
    // Reported by a fixed word only.
    const text = JSON.stringify(h.reportError.mock.calls);
    expect(text).toContain('auto-response.kinds_unreadable');
    expect(text).not.toContain('database text');
  });

  it('one kind in record only is asked; the others stay unasked', async () => {
    database({
      platform_auto_response_kinds_read: [
        () => ok(kindsRead((k) => (k === 'pause_auto_delete' ? 'record_only' : 'off'))),
      ],
      platform_auto_response_decide: [() => ok(answer('would_have', 'not_armed'))],
    });
    expect(await decided(ASKS.keep_restore_point())).toEqual({
      status: 'not_asked',
      why: 'kind_off',
    });
    expect(await decided(ASKS.pause_auto_delete())).toMatchObject({
      status: 'decided',
      outcome: 'would_have',
    });
    expect(h.calls).toEqual([
      'rpc:platform_auto_response_kinds_read',
      'rpc:platform_auto_response_decide',
    ]);
  });
});

describe('a kind in record only: what each detector costs and what it asks', () => {
  beforeEach(() => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [() => ok(answer('would_have', 'not_armed'))],
    });
  });

  // The calls of one decision with the kinds read already kept.
  const COST: Record<(typeof WIRED)[number], string[]> = {
    end_unexplained_session: ['auth:getUserById', 'rpc:platform_auto_response_decide'],
    prove_again_new_place: [
      'from:organization_members',
      'auth:getUserById',
      'rpc:platform_auto_response_decide',
    ],
    prove_again_export_burst: ['auth:getUserById', 'rpc:platform_auto_response_decide'],
    keep_restore_point: ['from:restore_points', 'rpc:platform_auto_response_decide'],
    pause_auto_delete: ['rpc:platform_auto_response_decide'],
    hold_invites_after_not_me: [
      'from:organization_members',
      'auth:getUserById',
      'rpc:platform_auto_response_decide',
    ],
    require_code_after_not_me: [
      'from:organization_members',
      'auth:getUserById',
      'rpc:platform_auto_response_decide',
    ],
  };

  it.each(WIRED)('%s: its calls, after one kinds read', async (kind) => {
    await decided(ASKS.pause_auto_delete());
    h.calls = [];
    expect(await decided(ASKS[kind]())).toMatchObject({ status: 'decided', outcome: 'would_have' });
    expect(h.calls).toEqual(COST[kind]);
  });

  it.each(WIRED)("%s: the ask is core's, with the organization where the kind takes one", async (kind) => {
    await decided(ASKS[kind]());
    const [args] = decideArgs();
    const ask = args!.p_ask;
    expect(ask.kind).toBe(kind);
    expect(ask.signal_reason).toBe(ASKS[kind]().signalReason);
    expect(ask.params).toEqual({});
    const expected: Record<(typeof WIRED)[number], Record<string, unknown>> = {
      end_unexplained_session: { target_user_id: USER, target_session_id: SESSION, life_seconds: 0 },
      prove_again_new_place: {
        target_user_id: USER,
        target_session_id: SESSION,
        target_org_id: ORG_A,
        life_seconds: 86_400,
      },
      prove_again_export_burst: { target_user_id: USER, target_org_id: ORG_A, life_seconds: 3_600 },
      keep_restore_point: {
        target_org_id: ORG_A,
        target_object_id: POINT_NEW,
        life_seconds: 2_592_000,
      },
      pause_auto_delete: { target_org_id: ORG_A, life_seconds: 604_800 },
      hold_invites_after_not_me: { target_user_id: USER, target_org_id: ORG_A, life_seconds: 604_800 },
      require_code_after_not_me: { target_user_id: USER, target_org_id: ORG_A, life_seconds: 604_800 },
    };
    const { kind: _k, signal_reason: _r, signal_ref: _s, params: _p, ...rest } = ask;
    expect(rest).toEqual(expected[kind]);
    expect(args!.p_web).toMatchObject({ armed: false, signature_ok: false, admin_clear: true });
  });

  it.each(['end_unexplained_session', 'prove_again_new_place', 'prove_again_export_burst', 'hold_invites_after_not_me', 'require_code_after_not_me'] as const)(
    "%s with the platform admin as the target: the web's half answers not clear before the database is asked",
    async (kind) => {
      h.getUserById.mockImplementation(() =>
        ok({ user: { id: USER, email: ' Admin@Example.test', factors: [VERIFIED] } }),
      );
      await decided(ASKS[kind]());
      const order = h.calls.filter((c) => c !== 'rpc:platform_auto_response_kinds_read');
      expect(order.indexOf('auth:getUserById')).toBeLessThan(
        order.indexOf('rpc:platform_auto_response_decide'),
      );
      expect(decideArgs()[0]!.p_web.admin_clear).toBe(false);
      expect(decideArgs()[0]!.p_admin_emails).toEqual(['admin@example.test']);
    },
  );

  it.each([
    ['no @', 'someone.example.test'],
    ['two @', 'a@b@example.test'],
    ['nothing before the @', '@example.test'],
    ['nothing after the @', 'someone@'],
    ['white space inside', 'some one@example.test'],
    ['too short', 'a@'],
    ['too long', `${'a'.repeat(320)}@example.test`],
  ])(
    'a malformed allowlist entry (%s) is handled once: not asked, no database call, no second ask, one report',
    async (_what, bad) => {
      h.allowlist = `admin@example.test, ${bad}`;
      const kinds = [
        'hold_invites_after_not_me',
        'require_code_after_not_me',
        'prove_again_new_place',
        'end_unexplained_session',
      ] as const;
      for (const kind of kinds) {
        h.calls = [];
        h.queries = [];
        // Whatever the database might answer, it is not asked.
        database({
          platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
          platform_auto_response_decide: [() => ok(answer('skipped', 'cannot_tell'))],
        });
        expect(await decided(ASKS[kind]())).toEqual({ status: 'not_asked', why: 'cannot_tell' });
        // Not one call but the kinds read (kept after the first): no decision, no account read, no re-ask.
        expect(h.calls.filter((c) => c !== 'rpc:platform_auto_response_kinds_read')).toEqual([]);
        expect(h.queries).toEqual([]);
      }
      expect(decideArgs()).toHaveLength(0);
      const reports = h.reportError.mock.calls.filter((c) =>
        JSON.stringify(c).includes('auto-response.allowlist_malformed'),
      );
      expect(reports).toHaveLength(1);
      // Fixed words only: no entry text.
      expect(JSON.stringify(reports)).not.toContain('example.test');
      expect(JSON.stringify(reports)).not.toContain(bad.slice(0, 12));
    },
  );

  it('a well-formed list is asked as before, and a preservation is not held back by a malformed entry', async () => {
    h.allowlist = 'admin@example.test, second.admin@example.test';
    await decided(ASKS.hold_invites_after_not_me());
    expect(decideArgs()).toHaveLength(1);
    h.allowlist = 'admin@example.test, not an address';
    await decided(ASKS.pause_auto_delete());
    await decided(ASKS.keep_restore_point());
    expect(decideArgs().map((a) => a.p_ask.kind)).toEqual([
      'hold_invites_after_not_me',
      'pause_auto_delete',
      'keep_restore_point',
    ]);
  });

  it('the kinds that ask for the code skip an account with no second step; the others do not', async () => {
    h.getUserById.mockImplementation(() => ok({ user: { id: USER, email: 'someone@example.test' } }));
    for (const kind of WIRED) await decided(ASKS[kind]());
    const skips = Object.fromEntries(decideArgs().map((a) => [a.p_ask.kind, a.p_web.skip]));
    expect(skips).toEqual({
      end_unexplained_session: null,
      prove_again_new_place: 'no_second_factor',
      prove_again_export_burst: 'no_second_factor',
      keep_restore_point: null,
      pause_auto_delete: null,
      hold_invites_after_not_me: null,
      require_code_after_not_me: 'no_second_factor',
    });
    // An unverified factor is no second step; an account that cannot be read is not judged.
    h.rpc.mockClear();
    h.getUserById.mockImplementation(() =>
      ok({ user: { id: USER, email: 'someone@example.test', factors: [{ status: 'unverified' }] } }),
    );
    await decided(ASKS.require_code_after_not_me());
    h.getUserById.mockImplementation(() => fail('user_not_found'));
    await decided(ASKS.require_code_after_not_me());
    expect(decideArgs().map((a) => [a.p_web.skip, a.p_web.admin_clear])).toEqual([
      ['no_second_factor', true],
      [null, false],
    ]);
  });
});

describe("the account's organization, read when the decision runs (I1, E4, H2)", () => {
  beforeEach(() => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [() => ok(answer('would_have', 'not_armed'))],
    });
  });

  async function organizationAsked(kind: 'hold_invites_after_not_me' | 'prove_again_new_place' = 'hold_invites_after_not_me') {
    h.rpc.mockClear();
    await decided(ASKS[kind]());
    const [args] = decideArgs();
    return args ? (args.p_ask.target_org_id ?? 'none named') : 'not asked';
  }

  it('several memberships: the oldest accepted one, whatever the default organization says', async () => {
    h.tables.organization_members = [
      member(ORG_B, '2025-03-01T00:00:00Z'),
      member(ORG_A, '2025-02-01T00:00:00Z'),
      member(ORG_C, '2025-04-01T00:00:00Z'),
    ];
    expect(await organizationAsked()).toBe(ORG_A);
    h.tables.user_profiles = [{ id: USER, default_organization_id: ORG_C }];
    expect(await organizationAsked()).toBe(ORG_A);
    expect(await organizationAsked('prove_again_new_place')).toBe(ORG_A);
  });

  it('changing the default organization does not change the organization named', async () => {
    h.tables.organization_members = [
      member(ORG_B, '2025-03-01T00:00:00Z'),
      member(ORG_A, '2025-02-01T00:00:00Z'),
      member(ORG_C, '2025-04-01T00:00:00Z'),
    ];
    const named: unknown[] = [];
    for (const chosen of [null, ORG_A, ORG_B, ORG_C, 'a value that is no organization']) {
      h.tables.user_profiles = [{ id: USER, default_organization_id: chosen }];
      named.push(await organizationAsked());
      named.push(await organizationAsked('prove_again_new_place'));
    }
    expect(new Set(named)).toEqual(new Set([ORG_A]));
    // The default is not even read.
    expect(h.queries.some((q) => q.table === 'user_profiles')).toBe(false);
  });

  it("memberships made in the same instant: the membership's own id decides, and the same one every time", async () => {
    h.tables.organization_members = [
      member(ORG_A, '2025-02-01T00:00:00Z', { id: 'm-3' }),
      member(ORG_B, '2025-02-01T00:00:00Z', { id: 'm-1' }),
      member(ORG_C, '2025-02-01T00:00:00Z', { id: 'm-2' }),
    ];
    expect(await organizationAsked()).toBe(ORG_B);
    expect(await organizationAsked()).toBe(ORG_B);
  });

  it('the memberships are read as 0474 counts them: accepted, not an act-as seat, this account', async () => {
    await organizationAsked();
    const read = h.queries.find((q) => q.table === 'organization_members')!;
    expect(read.filters).toEqual([
      { op: 'eq', column: 'user_id', value: USER },
      { op: 'not_is', column: 'accepted_at', value: null },
      { op: 'is', column: 'impersonation_expires_at', value: null },
    ]);
    expect(read.order).toEqual([
      { column: 'created_at', ascending: true },
      { column: 'id', ascending: true },
    ]);
  });

  it('an act-as seat or an invitation not accepted is never the organization', async () => {
    h.tables.organization_members = [
      member(ORG_B, '2024-01-01T00:00:00Z', { impersonation_expires_at: '2026-01-04T00:00:00Z' }),
      member(ORG_C, '2024-06-01T00:00:00Z', { accepted_at: null }),
      member(ORG_A, '2025-01-01T00:00:00Z'),
    ];
    h.tables.user_profiles = [{ id: USER, default_organization_id: ORG_B }];
    expect(await organizationAsked()).toBe(ORG_A);
  });

  it('a removed membership is not the organization: the oldest current is named', async () => {
    h.tables.user_profiles = [{ id: USER, default_organization_id: ORG_B }];
    h.tables.organization_members = [member(ORG_C, '2025-05-01T00:00:00Z')];
    expect(await organizationAsked()).toBe(ORG_C);
  });

  it("none: the decision names none (the database's bucket of none)", async () => {
    h.tables.organization_members = [];
    h.tables.user_profiles = [{ id: USER, default_organization_id: ORG_A }];
    expect(await organizationAsked()).toBe('none named');
    expect(await organizationAsked('prove_again_new_place')).toBe('none named');
  });

  it('a read that fails, or a row not of its shape: not asked, reported by a fixed word', async () => {
    h.failTable = 'organization_members';
    expect(await decided(ASKS.require_code_after_not_me())).toEqual({
      status: 'not_asked',
      why: 'target_unreadable',
    });
    h.failTable = null;
    h.tables.organization_members = [{ ...member(ORG_A, '2025-01-01T00:00:00Z'), organization_id: 'not-an-id' }];
    expect(await decided(ASKS.require_code_after_not_me())).toMatchObject({ status: 'not_asked' });
    expect(decideArgs()).toHaveLength(0);
    expect(JSON.stringify(h.reportError.mock.calls)).toContain('auto-response.target_unreadable');
  });

  it("a detector never chooses it: an organization beside the account's read is refused, and so is a preservation's", async () => {
    expect(
      await decided({ ...ASKS.hold_invites_after_not_me(), targetOrgId: ORG_B }),
    ).toEqual({ status: 'refused', word: 'not_a_target' });
    expect(
      await decided({
        ...ASKS.pause_auto_delete(),
        targetOrgId: undefined,
        organizationFromAccount: true,
      }),
    ).toEqual({ status: 'refused', word: 'not_a_target' });
    expect(h.calls).toEqual([]);
  });
});

describe('the "not me" kinds: the organization read again, and the retries', () => {
  const asked = () => decideArgs().map((a) => a.p_ask.target_org_id ?? null);

  it('org_mismatch: the memberships are read again and the decision asked once more, with what they say now', async () => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [
        () => {
          // The membership went between the read and the decision.
          h.tables.organization_members = [member(ORG_B, '2025-06-01T00:00:00Z')];
          return ok(answer('skipped', 'org_mismatch'));
        },
        () => ok(answer('would_have', 'not_armed')),
      ],
    });
    expect(await decided(ASKS.hold_invites_after_not_me())).toMatchObject({
      status: 'decided',
      outcome: 'would_have',
    });
    expect(asked()).toEqual([ORG_A, ORG_B]);
    expect(h.queries.filter((q) => q.table === 'organization_members')).toHaveLength(2);
  });

  it('once only: a second org_mismatch is the answer', async () => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [() => ok(answer('skipped', 'org_mismatch'))],
    });
    expect(await decided(ASKS.require_code_after_not_me())).toMatchObject({
      outcome: 'skipped',
      whyNot: 'org_mismatch',
    });
    expect(asked()).toEqual([ORG_A, ORG_A]);
  });

  it("cannot_tell with the web's half clear (the database's read failed): read again and asked once more", async () => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [
        () => ok(answer('skipped', 'cannot_tell')),
        () => ok(answer('would_have', 'not_armed')),
      ],
    });
    expect(await decided(ASKS.hold_invites_after_not_me())).toMatchObject({ outcome: 'would_have' });
    expect(asked()).toEqual([ORG_A, ORG_A]);
  });

  it("cannot_tell when the web's own half was not clear (the admin, an unreadable account) is not asked again", async () => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [() => ok(answer('skipped', 'cannot_tell'))],
    });
    h.getUserById.mockImplementation(() => ok({ user: { id: USER, email: 'admin@example.test' } }));
    await decided(ASKS.hold_invites_after_not_me());
    h.getUserById.mockImplementation(() => fail('user_not_found'));
    await decided(ASKS.require_code_after_not_me());
    expect(asked()).toEqual([ORG_A, ORG_A]);
  });

  it('a read that fails on the second try leaves the first answer', async () => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [
        () => {
          h.failTable = 'organization_members';
          return ok(answer('skipped', 'org_mismatch'));
        },
      ],
    });
    expect(await decided(ASKS.hold_invites_after_not_me())).toMatchObject({
      outcome: 'skipped',
      whyNot: 'org_mismatch',
    });
    expect(asked()).toEqual([ORG_A]);
  });

  it('55P03: one more try of the same ask, never twice; the organization is not read again for it', async () => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [() => fail('55P03')],
    });
    expect(await decided(ASKS.require_code_after_not_me())).toEqual({
      status: 'did_not_act',
      why: 'busy',
    });
    expect(asked()).toEqual([ORG_A, ORG_A]);
    expect(h.queries.filter((q) => q.table === 'organization_members')).toHaveLength(1);
  });

  it('a kind whose organization is not read is never asked again for it (I1 on org_mismatch, a preservation)', async () => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [() => ok(answer('skipped', 'cannot_tell'))],
    });
    await decided(ASKS.prove_again_new_place());
    await decided(ASKS.pause_auto_delete());
    await decided(ASKS.prove_again_export_burst());
    expect(decideArgs()).toHaveLength(3);
  });
});

describe('keep_restore_point: the restore point is read when the decision runs', () => {
  beforeEach(() => {
    database({
      platform_auto_response_kinds_read: [() => ok(ALL_RECORD_ONLY)],
      platform_auto_response_decide: [() => ok(answer('would_have', 'not_armed'))],
    });
  });

  it("the organization's newest from before the burst; never one made during it or another organization's", async () => {
    await decided(ASKS.keep_restore_point());
    expect(decideArgs()[0]!.p_ask.target_object_id).toBe(POINT_NEW);
    const read = h.queries.find((q) => q.table === 'restore_points')!;
    expect(read.columns).toBe('id');
    expect(read.filters).toEqual([
      { op: 'eq', column: 'organization_id', value: ORG_A },
      { op: 'lt', column: 'created_at', value: '2026-01-02T12:00:00.000Z' },
    ]);
    expect(read.limit).toBe(1);
  });

  it('a point from before the window start is chosen even when a newer one exists before the earliest counted row', async () => {
    await decided({
      ...ASKS.keep_restore_point(),
      restorePointBefore: '2026-01-02T10:00:00.000Z',
      restorePointFallbackBefore: '2026-01-02T12:00:00.000Z',
    });
    expect(decideArgs()[0]!.p_ask.target_object_id).toBe(POINT_OLD);
    // The first cut-off answered: the fallback is not read.
    expect(h.queries.filter((q) => q.table === 'restore_points')).toHaveLength(1);
  });

  it('none from before the window start: the newest before the earliest counted row, never one made after it', async () => {
    await decided({
      ...ASKS.keep_restore_point(),
      restorePointBefore: '2025-12-31T00:00:00.000Z',
      restorePointFallbackBefore: '2026-01-02T12:00:00.000Z',
    });
    expect(decideArgs()[0]!.p_ask.target_object_id).toBe(POINT_NEW);
    const reads = h.queries.filter((q) => q.table === 'restore_points');
    expect(reads).toHaveLength(2);
    expect(reads[1]!.filters).toContainEqual({
      op: 'lt',
      column: 'created_at',
      value: '2026-01-02T12:00:00.000Z',
    });
    // Only points made after the earliest counted row: none is chosen.
    h.rpc.mockClear();
    h.tables.restore_points = [
      { id: POINT_DURING, organization_id: ORG_A, created_at: '2026-01-02T12:30:00Z' },
    ];
    await decided({
      ...ASKS.keep_restore_point(),
      restorePointBefore: '2025-12-31T00:00:00.000Z',
      restorePointFallbackBefore: '2026-01-02T12:00:00.000Z',
    });
    expect(decideArgs()).toHaveLength(0);
  });

  it('neither cut-off has a point: not asked; a fallback without the first cut-off is refused', async () => {
    expect(
      await decided({
        ...ASKS.keep_restore_point(),
        restorePointBefore: '2025-12-31T00:00:00Z',
        restorePointFallbackBefore: '2025-12-30T00:00:00Z',
      }),
    ).toEqual({ status: 'not_asked', why: 'no_restore_point' });
    expect(decideArgs()).toHaveLength(0);
    expect(
      await decided({
        ...ASKS.pause_auto_delete(),
        restorePointFallbackBefore: '2026-01-02T12:00:00Z',
      }),
    ).toEqual({ status: 'refused', word: 'not_a_target' });
  });

  it('none from before the burst: not asked (nothing to keep)', async () => {
    expect(
      await decided({ ...ASKS.keep_restore_point(), restorePointBefore: '2025-12-31T00:00:00Z' }),
    ).toEqual({ status: 'not_asked', why: 'no_restore_point' });
    expect(decideArgs()).toHaveLength(0);
  });

  it('a read that fails: not asked', async () => {
    h.failTable = 'restore_points';
    expect(await decided(ASKS.keep_restore_point())).toEqual({
      status: 'not_asked',
      why: 'target_unreadable',
    });
  });

  it('a time that is not one, or a restore point named by the detector, or the read on another kind: refused', async () => {
    for (const ask of [
      { ...ASKS.keep_restore_point(), restorePointBefore: 'yesterday' },
      { ...ASKS.keep_restore_point(), targetObjectId: POINT_OLD },
      { ...ASKS.pause_auto_delete(), restorePointBefore: '2026-01-02T12:00:00.000Z' },
    ]) {
      expect(await decided(ask)).toEqual({ status: 'refused', word: 'not_a_target' });
    }
    expect(h.calls).toEqual([]);
  });
});
