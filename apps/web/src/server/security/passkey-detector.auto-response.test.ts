import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Release S5-R3a: the passkey detector's new finding (a session raised with
 * no record of ours) also asks the decision module about that one session
 * (end_unexplained_session), record only. Security invariant: the run's
 * summary, reports, security events, memory rows, endings, broadcasts and
 * emails are the same whether the ask succeeds, throws or never settles; the
 * ask is the finding's last step, with core's words and that one session;
 * nothing is asked for a raise that is explained, already reported, or not
 * examined; the ending setting is read as before and decides nothing here.
 */

interface Row {
  id: number;
  user_id: string | null;
  event: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

const h = vi.hoisted(() => ({
  rp: { rpId: 'localhost', origins: ['http://localhost:3000'] } as {
    rpId: string;
    origins: string[];
  } | null,
  settings: { data: { passkeys_on: true, passkey_check_ends_sessions: true }, error: null } as {
    data: unknown;
    error: unknown;
  },
  settingsColumns: [] as string[],
  sessions: { data: [] as unknown[], error: null } as { data: unknown; error: unknown },
  audit: [] as Row[],
  endAnswer: { data: true, error: null } as { data: unknown; error: unknown },
  paced: new Set<string>(),
  /** Every side effect, in order. */
  steps: [] as string[],
  reports: [] as unknown[],
  events: [] as unknown[],
  memory: [] as unknown[],
  endAsked: [] as unknown[],
  broadcasts: [] as unknown[],
  emails: [] as string[],
  /** The scheduler double: what it was asked, and how it behaves. */
  asks: [] as unknown[],
  schedule: 'ok' as 'ok' | 'throw' | 'hang',
}));

vi.mock('@/server/security/auto-response/decide', () => ({
  scheduleAutoResponseDecision: (ask: unknown) => {
    h.asks.push(ask);
    h.steps.push('decision');
    if (h.schedule === 'throw') throw new Error('the scheduler failed');
    // A scheduler that never settles: the detector must not be waiting on it.
    if (h.schedule === 'hang') return new Promise(() => undefined) as unknown as void;
  },
}));
vi.mock('@/lib/auth/passkey-relying-party', () => ({ passkeyRelyingParty: () => h.rp }));
vi.mock('@/lib/error-reporter', () => ({
  reportError: async (_e: unknown, ctx: { tag: string }) => {
    h.reports.push(ctx);
    h.steps.push(`report:${ctx.tag}`);
  },
}));
vi.mock('@/server/services/auth-audit', () => ({
  resolveDefaultOrgAndRole: async () => ({ organizationId: null, role: null }),
}));
vi.mock('@/server/services/audit', () => ({
  insertAuditRowReported: async (r: Record<string, unknown>) => {
    h.memory.push(r);
    h.steps.push('memory');
    h.audit.push({
      id: 900_000 + h.memory.length,
      user_id: r.user_id as string | null,
      event: r.event as string,
      metadata: r.metadata as Row['metadata'],
      created_at: new Date().toISOString(),
    });
    return true;
  },
}));
vi.mock('./events', () => ({
  recordSecurityEvent: async (e: unknown) => {
    h.events.push(e);
    h.steps.push('event');
  },
}));
vi.mock('@/server/services/sessions', () => ({
  broadcastEndedSessions: async (...args: unknown[]) => {
    h.broadcasts.push(args);
    h.steps.push('broadcast');
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (key: string) => {
    if (h.paced.has(key)) return { allowed: false };
    h.paced.add(key);
    return { allowed: true };
  },
}));
vi.mock('./passkey-emails', () => ({
  sendPasskeySignInEndedEmail: (to: string) => {
    h.emails.push(to);
    h.steps.push('email');
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { email: 'member@example.test' } }, error: null }),
      },
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'passkey_end_bridge_session') {
        h.endAsked.push(args.p_session_id);
        h.steps.push('end');
        return h.endAnswer;
      }
      return h.sessions;
    },
    from: (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      let range: [number, number] = [0, Infinity];
      const q = {
        select: (columns: string) => {
          if (table === 'platform_settings') h.settingsColumns.push(columns);
          return q;
        },
        limit: () => q,
        order: () => q,
        maybeSingle: async () => h.settings,
        in: (col: string, vs: string[]) => (
          filters.push((r) => vs.includes(String(r[col as keyof Row]))),
          q
        ),
        gte: (col: string, v: string) => (
          filters.push((r) => String(r[col as keyof Row]) >= v),
          q
        ),
        range: (a: number, b: number) => ((range = [a, b]), q),
        then(resolve: (v: { data: unknown; error: unknown }) => unknown) {
          const rows = h.audit
            .filter((r) => filters.every((f) => f(r)))
            .slice(range[0], range[1] + 1);
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        },
      };
      return q;
    },
  }),
}));

import { MAX_FINDINGS, runPasskeyDetector } from './passkey-detector';

const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const U = '11111111-1111-4111-8111-111111111111';
const S = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let nextId = 1;

function session(extra: Record<string, unknown> = {}) {
  return {
    session_id: S,
    user_id: U,
    factor_id: 'bridge-1',
    recorded: true,
    aal: 'aal2',
    created_at: ago(60 * MIN),
    updated_at: ago(20 * MIN),
    raised_at: ago(20 * MIN),
    ...extra,
  };
}
function raiseRow(at: string, sessionId = S): Row {
  return {
    id: nextId++,
    user_id: U,
    event: 'passkey.bridge_raise',
    metadata: { session_id: sessionId },
    created_at: at,
  };
}

function reset() {
  h.rp = { rpId: 'localhost', origins: ['http://localhost:3000'] };
  h.settings = { data: { passkeys_on: true, passkey_check_ends_sessions: true }, error: null };
  h.settingsColumns = [];
  h.sessions = { data: [], error: null };
  h.audit = [];
  h.endAnswer = { data: true, error: null };
  h.paced = new Set();
  h.steps = [];
  h.reports = [];
  h.events = [];
  h.memory = [];
  h.endAsked = [];
  h.broadcasts = [];
  h.emails = [];
  h.asks = [];
  h.schedule = 'ok';
}

beforeEach(() => {
  reset();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

/** Everything a run did but the asks, comparable across runs (times taken out). */
function effects(summary: unknown) {
  const timeless = (v: unknown) =>
    JSON.parse(
      JSON.stringify(v).replace(/"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/g, '"<time>"'),
    );
  return timeless({
    summary,
    steps: h.steps.filter((s) => s !== 'decision'),
    reports: h.reports,
    events: h.events,
    memory: h.memory,
    endAsked: h.endAsked,
    broadcasts: h.broadcasts,
    emails: h.emails,
    settingsColumns: h.settingsColumns,
  });
}

describe('a new finding asks the decision module about that one session', () => {
  it.each([
    ['ending on', true],
    ['ending off (the default)', false],
  ])('%s: the same summary and side effects whether the ask succeeds, throws or never settles', async (_what, ends) => {
    const runs: unknown[] = [];
    for (const mode of ['ok', 'throw', 'hang'] as const) {
      reset();
      h.schedule = mode;
      h.settings = { data: { passkeys_on: true, passkey_check_ends_sessions: ends }, error: null };
      h.sessions = { data: [session()], error: null };
      const summary = await runPasskeyDetector();
      expect(summary).toMatchObject({ unexplained: 1, mode: ends ? 'end' : 'report_only' });
      expect(h.asks).toHaveLength(1);
      runs.push(effects(summary));
    }
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
  });

  it("the ask: core's words, that one session of that account, a single act, the minute of the finding", async () => {
    h.sessions = { data: [session()], error: null };
    const before = new Date().toISOString().slice(0, 16);
    await runPasskeyDetector();
    const after = new Date().toISOString().slice(0, 16);
    expect(h.asks).toHaveLength(1);
    const ask = h.asks[0] as Record<string, unknown>;
    expect(Object.keys(ask).sort()).toEqual([
      'kind',
      'lifeSeconds',
      'signalReason',
      'signalRef',
      'targetSessionId',
      'targetUserId',
    ]);
    expect(ask).toMatchObject({
      kind: 'end_unexplained_session',
      signalReason: 'passkey_unexplained_sign_in',
      targetUserId: U,
      targetSessionId: S,
      lifeSeconds: 0,
    });
    const minute = /^passkey_unexplained_sign_in\|(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z$/.exec(
      String(ask.signalRef),
    )?.[1];
    expect([before, after]).toContain(minute);
  });

  it("is the finding's last step: after its report, its security event, its memory, its end and its email", async () => {
    h.sessions = { data: [session()], error: null };
    await runPasskeyDetector();
    const at = h.steps.indexOf('decision');
    for (const step of ['end', 'report:passkeys.bridge_session_unexplained', 'event', 'memory', 'email']) {
      expect(h.steps.indexOf(step), step).toBeGreaterThanOrEqual(0);
      expect(h.steps.indexOf(step), step).toBeLessThan(at);
    }
  });

  it('one ask per new finding, up to the run\'s cap of findings', async () => {
    const sessions = [];
    for (let i = 0; i < MAX_FINDINGS + 2; i += 1) {
      sessions.push(
        session({
          session_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`,
          user_id: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
        }),
      );
    }
    h.sessions = { data: sessions, error: null };
    const s = await runPasskeyDetector();
    expect(s.unexplained).toBe(MAX_FINDINGS);
    expect(h.asks).toHaveLength(MAX_FINDINGS);
  });
});

describe('nothing is asked when there is no new finding', () => {
  it('an explained raise', async () => {
    h.sessions = { data: [session()], error: null };
    h.audit = [raiseRow(ago(20 * MIN + 1500))];
    expect(await runPasskeyDetector()).toMatchObject({ explained: 1, unexplained: 0 });
    expect(h.asks).toEqual([]);
  });

  it('a raise already reported, and the retry of its failed end', async () => {
    h.sessions = { data: [session()], error: null };
    h.endAnswer = { data: null, error: { code: 'XX000' } };
    await runPasskeyDetector();
    expect(h.asks).toHaveLength(1);
    const second = await runPasskeyDetector();
    expect(second).toMatchObject({ unexplained: 0, alreadyReported: 1, retries: { tried: 1 } });
    expect(h.asks).toHaveLength(1);
  });

  it('a raise of the last two minutes, a session whose raise time cannot be read, passkeys not set up, a list that cannot be read', async () => {
    h.sessions = { data: [session({ raised_at: ago(MIN) })], error: null };
    await runPasskeyDetector();
    h.sessions = { data: [session({ raised_at: null })], error: null };
    await runPasskeyDetector();
    h.sessions = { data: null, error: { code: '57014' } };
    await runPasskeyDetector();
    h.rp = null;
    h.sessions = { data: [session()], error: null };
    await runPasskeyDetector();
    expect(h.asks).toEqual([]);
  });
});
