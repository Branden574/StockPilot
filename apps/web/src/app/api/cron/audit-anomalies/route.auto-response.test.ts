import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Release S5-R3a: the hourly monitor's mass delete or archive finding also
 * asks the decision module, once per organization, to pause its archive
 * clean-up (pause_auto_delete) and to keep its newest restore point from
 * before the burst (keep_restore_point), record only. Security invariant: the
 * answer, the summary line and every report are the same whether the asks
 * succeed, throw or never settle; the asks come after the summary line, with
 * core's words and the organization only; "before the burst" is the start of
 * the hour's window (the older, safe choice, which covers a burst that began
 * the hour before), with the organization's earliest counted row (one pass
 * over the rows, all people at once) as the module's fallback; nothing is asked when
 * no mass delete or archive was found.
 */

const h = vi.hoisted(() => ({
  SECRET: 'route-test-value',
  rows: [] as unknown[],
  queryError: null as null | { message: string },
  steps: [] as string[],
  reports: [] as Array<{ message: string; ctx: unknown }>,
  asks: [] as Array<Record<string, unknown>>,
  schedule: 'ok' as 'ok' | 'throw' | 'hang',
}));

vi.mock('@/server/security/policy-change-alert', () => ({
  alertOnPolicyLoweredOutsideTheApp: async () => ({ scanned: 0, alerted: 0 }),
}));
vi.mock('@/lib/env', () => ({ env: { CRON_SECRET: h.SECRET } }));
vi.mock('@/lib/error-reporter', () => ({
  reportError: async (e: Error, ctx: unknown) => {
    h.steps.push('report');
    h.reports.push({ message: e.message, ctx });
  },
}));
vi.mock('@/server/security/passkey-detector', () => ({
  runPasskeyDetector: async () => {
    h.steps.push('passkey');
  },
}));
vi.mock('@/server/security/auto-response/decide', () => ({
  scheduleAutoResponseDecision: (ask: Record<string, unknown>) => {
    h.asks.push(ask);
    h.steps.push('decision');
    if (h.schedule === 'throw') throw new Error('the scheduler failed');
    if (h.schedule === 'hang') return new Promise(() => undefined) as unknown as void;
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.in = () => chain;
      chain.gte = () => chain;
      chain.order = () => chain;
      chain.range = async () =>
        h.queryError ? { data: null, error: h.queryError } : { data: h.rows, error: null };
      return chain;
    },
  }),
}));

import { GET } from './route';

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_1 = '11111111-1111-4111-8111-111111111111';
const USER_2 = '22222222-2222-4222-8222-222222222222';
const USER_3 = '33333333-3333-4333-8333-333333333333';

function request(authorization = `Bearer ${h.SECRET}`) {
  return new Request('https://app.example.com/api/cron/audit-anomalies', {
    headers: { authorization },
  });
}

/** `n` deletes or archives by one person in one organization, a minute apart from `startMinute`. */
function burst(org: string, user: string, n: number, startMinute: number, extra: Record<string, unknown> = {}) {
  const t0 = Date.now() - 50 * 60_000;
  return Array.from({ length: n }, (_, i) => ({
    event: i % 2 === 0 ? 'inventory.item.deleted' : 'inventory.item.archived',
    user_id: user,
    organization_id: org,
    ip: null,
    metadata: null,
    created_at: new Date(t0 + (startMinute + i) * 60_000).toISOString(),
    ...extra,
  }));
}

let info: ReturnType<typeof vi.spyOn>;

function reset() {
  h.rows = [];
  h.queryError = null;
  h.steps = [];
  h.reports = [];
  h.asks = [];
  h.schedule = 'ok';
  info?.mockRestore();
  info = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    h.steps.push(`summary:${String(args[1])}`);
  });
}

beforeEach(reset);
afterEach(() => info.mockRestore());

/** The org's earliest counted delete or archive: the fallback cut-off. */
function at(rows: unknown[], index: number) {
  return (rows[index] as { created_at: string }).created_at;
}

/** The restore point's time limit must be the start of the hour's window the run read. */
function expectWindowStart(value: unknown, ranFrom: number, ranTo: number) {
  const at = Date.parse(String(value));
  expect(at).toBeGreaterThanOrEqual(ranFrom - 60 * 60_000);
  expect(at).toBeLessThanOrEqual(ranTo - 60 * 60_000);
}

describe('a mass delete or archive asks the decision module for each organization', () => {
  it('the same answer, summary line and reports whether the asks succeed, throw or never settle', async () => {
    const runs: unknown[] = [];
    for (const mode of ['ok', 'throw', 'hang'] as const) {
      reset();
      h.schedule = mode;
      h.rows = [...burst(ORG_A, USER_1, 25, 5), ...burst(ORG_B, USER_2, 30, 0)];
      const res = await GET(request());
      expect(res.status).toBe(200);
      expect(h.asks).toHaveLength(4);
      runs.push({
        status: res.status,
        body: await res.json(),
        steps: h.steps.filter((s) => s !== 'decision'),
        reports: h.reports,
      });
    }
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
  });

  it("the asks: core's words, the organization only, this minute; the restore point from before the start of the window", async () => {
    const a1 = burst(ORG_A, USER_1, 25, 10);
    const a2 = burst(ORG_A, USER_3, 26, 4);
    // A scheduled job's rows, earlier still: not counted, so not "before the burst".
    const job = burst(ORG_A, USER_1, 3, 0, { metadata: { is_system: true } });
    // Another person's few rows in the same organization, earlier: not part of the finding.
    const other = burst(ORG_A, USER_2, 2, 1);
    h.rows = [...job, ...other, ...a1, ...a2];
    const before = new Date().toISOString().slice(0, 16);
    const ranFrom = Date.now();
    await GET(request());
    const ranTo = Date.now();
    const after = new Date().toISOString().slice(0, 16);

    expect(h.asks).toHaveLength(2);
    const [pause, keep] = h.asks as [Record<string, unknown>, Record<string, unknown>];
    expect(pause).toEqual({
      kind: 'pause_auto_delete',
      signalReason: 'mass_mutation',
      signalRef: pause.signalRef,
      targetOrgId: ORG_A,
      lifeSeconds: 604_800,
    });
    expect(keep).toEqual({
      kind: 'keep_restore_point',
      signalReason: 'mass_mutation',
      signalRef: pause.signalRef,
      targetOrgId: ORG_A,
      restorePointBefore: keep.restorePointBefore,
      // The earliest COUNTED row of the flagged people: not the job's, not the other person's.
      restorePointFallbackBefore: at(a2, 0),
      lifeSeconds: 2_592_000,
    });
    // Not the first counted row (a burst that began the hour before is covered too).
    expectWindowStart(keep.restorePointBefore, ranFrom, ranTo);
    const minute = /^mass_mutation\|(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z$/.exec(String(pause.signalRef))?.[1];
    expect([before, after]).toContain(minute);
    for (const ask of h.asks) expect(ask).not.toHaveProperty('targetUserId');
  });

  it('one pair per organization, however many people it found there', async () => {
    h.rows = [...burst(ORG_A, USER_1, 25, 0), ...burst(ORG_A, USER_2, 25, 0), ...burst(ORG_B, USER_3, 25, 0)];
    await GET(request());
    expect(h.asks.map((a) => [a.kind, a.targetOrgId])).toEqual([
      ['pause_auto_delete', ORG_A],
      ['keep_restore_point', ORG_A],
      ['pause_auto_delete', ORG_B],
      ['keep_restore_point', ORG_B],
    ]);
  });

  it('every organization is asked with the same window start, in one pass over the findings', async () => {
    // 39 organizations of 25 rows each: one page of the window (PAGE_SIZE is 1000).
    const people = Array.from({ length: 39 }, (_, i) => {
      const hex = i.toString(16).padStart(4, '0');
      return {
        org: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa${hex}`,
        user: `11111111-1111-4111-8111-1111111111${i.toString(16).padStart(2, '0')}`,
      };
    });
    h.rows = people.flatMap((p, i) => burst(p.org, p.user, 25, i % 5));
    const ranFrom = Date.now();
    await GET(request());
    const ranTo = Date.now();
    const keeps = h.asks.filter((a) => a.kind === 'keep_restore_point');
    expect(keeps).toHaveLength(39);
    expect(new Set(keeps.map((k) => k.restorePointBefore)).size).toBe(1);
    expect(keeps.every((k) => typeof k.restorePointFallbackBefore === 'string')).toBe(true);
    expectWindowStart(keeps[0]!.restorePointBefore, ranFrom, ranTo);
    expect(ranTo - ranFrom).toBeLessThan(5_000);
  });

  it('rows whose time cannot be read give no fallback: still the start of the window', async () => {
    h.rows = burst(ORG_A, USER_1, 25, 0, { created_at: 'not a time' });
    const ranFrom = Date.now();
    await GET(request());
    const ranTo = Date.now();
    const keep = h.asks.find((a) => a.kind === 'keep_restore_point')!;
    expectWindowStart(keep.restorePointBefore, ranFrom, ranTo);
    expect(keep).not.toHaveProperty('restorePointFallbackBefore');
  });

  it('comes after every report and the summary line', async () => {
    h.rows = [...burst(ORG_A, USER_1, 25, 0), ...Array.from({ length: 5 }, () => ({
      event: 'mfa.code_refused',
      user_id: USER_2,
      organization_id: null,
      ip: null,
      metadata: null,
      created_at: new Date().toISOString(),
    }))];
    await GET(request());
    const first = h.steps.indexOf('decision');
    expect(first).toBeGreaterThan(h.steps.findIndex((s) => s.startsWith('summary:')));
    expect(h.steps.lastIndexOf('report')).toBeLessThan(first);
    expect(h.steps.slice(first)).toEqual(['decision', 'decision']);
  });
});

describe('nothing is asked when no mass delete or archive was found', () => {
  it('below the threshold, or only a scheduled job', async () => {
    h.rows = [...burst(ORG_A, USER_1, 24, 0), ...burst(ORG_B, USER_2, 40, 0, { metadata: { is_system: true } })];
    const res = await GET(request());
    expect(((await res.json()) as { byDetector: { massMutation: number } }).byDetector.massMutation).toBe(0);
    expect(h.asks).toEqual([]);
  });

  it('an unauthorized call, and a window that could not be read', async () => {
    h.rows = burst(ORG_A, USER_1, 30, 0);
    expect((await GET(request('Bearer wrong'))).status).toBe(401);
    h.queryError = { message: 'timeout' };
    expect((await GET(request())).status).toBe(500);
    expect(h.asks).toEqual([]);
  });
});
