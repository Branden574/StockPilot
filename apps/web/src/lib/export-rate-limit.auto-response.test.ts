// @vitest-environment node
// Node, not a DOM: a browser-like Request drops the header names a page may
// not set (Sec-Fetch-*), and the server receives them as sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Release S5-R3a: the export limiter's refusal (security.export_rate_limited)
 * also asks the decision module about that account in that organization
 * (prove_again_export_burst), record only. Security invariant: the 429, its
 * headers, the trip row, the alert and its gate are the same whether the ask
 * succeeds, throws or never settles; the ask is the refusal's last step, with
 * core's words, and at most once an hour per account (the alert gate's first
 * of the hour); nothing is asked under the limit, for another origin's page,
 * without an organization, or when a limiter could not count.
 */

const h = vi.hoisted(() => ({
  /** Answers of checkRateLimit, by key prefix. */
  budget: { allowed: false, count: 41, resetAt: 0, failed: false } as Record<string, unknown>,
  gate: { allowed: true, count: 1, resetAt: 0, failed: false } as Record<string, unknown> | 'throw',
  steps: [] as string[],
  limiterKeys: [] as string[],
  rows: [] as unknown[],
  alerts: [] as unknown[],
  reports: [] as unknown[],
  profileReads: 0,
  asks: [] as unknown[],
  schedule: 'ok' as 'ok' | 'throw' | 'hang',
}));

vi.mock('@/server/security/auto-response/decide', () => ({
  scheduleAutoResponseDecision: (ask: unknown) => {
    h.asks.push(ask);
    h.steps.push('decision');
    if (h.schedule === 'throw') throw new Error('the scheduler failed');
    if (h.schedule === 'hang') return new Promise(() => undefined) as unknown as void;
  },
}));
vi.mock('./rate-limit', () => ({
  checkRateLimit: async (key: string) => {
    h.limiterKeys.push(key);
    h.steps.push(`limit:${key.split(':')[0]}`);
    if (key.startsWith('export-alert:')) {
      if (h.gate === 'throw') throw new Error('the gate failed');
      return h.gate;
    }
    return h.budget;
  },
}));
vi.mock('@/server/services/audit', () => ({
  insertAuditRowReported: async (row: unknown) => {
    h.rows.push(row);
    h.steps.push('row');
    return true;
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            h.profileReads += 1;
            h.steps.push('profile');
            return { data: { email: 'member@example.test' } };
          },
        }),
      }),
    }),
  }),
}));
vi.mock('@/server/services/integration-events', () => ({
  dispatchEvent: async (...args: unknown[]) => {
    h.alerts.push(args);
    h.steps.push('alert');
  },
}));
vi.mock('@/lib/error-reporter', () => ({
  reportError: async (_e: unknown, ctx: unknown) => {
    h.reports.push(ctx);
    h.steps.push('report');
  },
}));

import { exportRateLimited } from './export-rate-limit';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const URL = 'https://app.test/api/inventory/export.csv';
const RESET_IN = 90_000;

function reset() {
  const resetAt = Date.now() + RESET_IN;
  h.budget = { allowed: false, count: 41, resetAt, failed: false };
  h.gate = { allowed: true, count: 1, resetAt, failed: false };
  h.steps = [];
  h.limiterKeys = [];
  h.rows = [];
  h.alerts = [];
  h.reports = [];
  h.profileReads = 0;
  h.asks = [];
  h.schedule = 'ok';
}

beforeEach(reset);

async function answer(res: Response | null) {
  if (res === null) return null;
  return {
    status: res.status,
    body: await res.json(),
    cacheControl: res.headers.get('cache-control'),
    retryAfter: res.headers.get('retry-after'),
  };
}

function sideEffects() {
  return {
    steps: h.steps.filter((s) => s !== 'decision'),
    limiterKeys: h.limiterKeys,
    rows: h.rows,
    alerts: h.alerts,
    reports: h.reports,
    profileReads: h.profileReads,
  };
}

describe("the refusal asks the decision module about that account's exports", () => {
  it.each([
    ['the first refusal of the hour (asked)', () => undefined, 1],
    [
      'a later refusal in the hour (not asked)',
      () => {
        h.gate = { allowed: false, count: 2, resetAt: Date.now() + RESET_IN, failed: false };
      },
      0,
    ],
  ])('%s: the same 429 and side effects whether the ask succeeds, throws or never settles', async (_what, arrange, asked) => {
    const runs: unknown[] = [];
    for (const mode of ['ok', 'throw', 'hang'] as const) {
      reset();
      arrange();
      h.schedule = mode;
      const res = await exportRateLimited(new Request(URL), USER, ORG);
      expect(res?.status).toBe(429);
      expect(h.asks).toHaveLength(asked);
      runs.push({ answer: await answer(res), effects: sideEffects() });
    }
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
  });

  it("the ask: core's words, that account and the organization the exports were for, one hour, this minute", async () => {
    const before = new Date().toISOString().slice(0, 16);
    await exportRateLimited(new Request(URL), USER, ORG);
    const after = new Date().toISOString().slice(0, 16);
    expect(h.asks).toHaveLength(1);
    const ask = h.asks[0] as Record<string, unknown>;
    expect(Object.keys(ask).sort()).toEqual([
      'kind',
      'lifeSeconds',
      'signalReason',
      'signalRef',
      'targetOrgId',
      'targetUserId',
    ]);
    expect(ask).toMatchObject({
      kind: 'prove_again_export_burst',
      signalReason: 'security.export_rate_limited',
      targetUserId: USER,
      targetOrgId: ORG,
      lifeSeconds: 3_600,
    });
    const minute = /^security\.export_rate_limited\|(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z$/.exec(
      String(ask.signalRef),
    )?.[1];
    expect([before, after]).toContain(minute);
  });

  it("is the refusal's last step: after the trip row, both limiters, the profile read and the alert", async () => {
    await exportRateLimited(new Request(URL), USER, ORG);
    expect(h.steps).toEqual([
      'limit:export',
      'row',
      'limit:export-alert',
      'profile',
      'alert',
      'decision',
    ]);
  });

  it('adds no read, write or limiter call of its own to a refusal', async () => {
    await exportRateLimited(new Request(URL), USER, ORG);
    expect(h.limiterKeys).toEqual([`export:${USER}`, `export-alert:${USER}`]);
    expect(h.profileReads).toBe(1);
    expect(h.rows).toHaveLength(1);
  });
});

describe('nothing is asked when the signal did not fire, or was not counted', () => {
  it('under the limit: the export proceeds and nothing is asked', async () => {
    h.budget = { allowed: true, count: 1, resetAt: Date.now() + RESET_IN, failed: false };
    expect(await exportRateLimited(new Request(URL), USER, ORG)).toBeNull();
    expect(h.asks).toEqual([]);
  });

  it("another origin's page: the 403 is first and nothing is asked", async () => {
    const res = await exportRateLimited(
      new Request(URL, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } }),
      USER,
      ORG,
    );
    expect(res?.status).toBe(403);
    expect(h.asks).toEqual([]);
  });

  it('no organization: the 429 as before, no row, no alert, nothing asked', async () => {
    const res = await exportRateLimited(new Request(URL), USER);
    expect(res?.status).toBe(429);
    expect(h.rows).toEqual([]);
    expect(h.asks).toEqual([]);
  });

  it('a budget that could not count (closed): refused as before, nothing asked', async () => {
    h.budget = { allowed: false, count: 0, resetAt: Date.now() + RESET_IN, failed: true };
    const res = await exportRateLimited(new Request(URL), USER, ORG);
    expect(res?.status).toBe(429);
    expect(h.alerts).toHaveLength(1);
    expect(h.asks).toEqual([]);
  });

  it('an alert gate that could not count (open): the alert is sent as before, nothing asked', async () => {
    h.gate = { allowed: true, count: 0, resetAt: Date.now() + RESET_IN, failed: true };
    const res = await exportRateLimited(new Request(URL), USER, ORG);
    expect(res?.status).toBe(429);
    expect(h.alerts).toHaveLength(1);
    expect(h.asks).toEqual([]);
  });

  it('an alert gate that throws: reported as before, the 429 as before, nothing asked', async () => {
    h.gate = 'throw';
    const res = await exportRateLimited(new Request(URL), USER, ORG);
    expect(res?.status).toBe(429);
    expect(h.reports).toHaveLength(1);
    expect(h.asks).toEqual([]);
  });
});
