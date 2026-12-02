import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: the timed release of the platform's API key pauses
 * (migration 0486's admin_release_due_api_key_pauses), through its cron
 * route. Pinned: CRON_SECRET fails closed before the service client is made;
 * the function is called again while it says there is more, at most 10 calls
 * and 20 s a run; a busy call (55P03) is tried again 500 ms later and three
 * in a row end the run; every key released gets ONE platform record
 * `api_key_released { key_id, prefix, paused_at, paused_until, by: 'schedule' }`
 * with the admin who paused it as the actor (their email read once per run);
 * a record that cannot be written is counted and reported, and the key stays
 * released; the function missing answers 200 with `missing`; any other
 * failure is reported and answered 500; the route never throws; every report
 * is a fixed sentence with counts and a code, never a key, a prefix, an
 * organization or an account; vercel.json runs it every 5 minutes.
 *
 * The function's answers are made up here as 0486 defines them. Made-up
 * organizations, keys and accounts only.
 */

const h = vi.hoisted(() => ({
  env: { CRON_SECRET: 'cron-secret-for-tests' as string | undefined },
  rpc: vi.fn(),
  profiles: vi.fn(),
  record: vi.fn(async (_input: unknown) => true),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  adminThrows: false,
  calls: [] as string[],
  profileQueries: [] as Array<Array<[string, unknown[]]>>,
}));

vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/server/services/platform/audit', () => ({ recordPlatformAudit: h.record }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (h.adminThrows) throw new Error('supabaseUrl is required');
    return {
      rpc: (fn: string, ...rest: unknown[]) => {
        h.calls.push(fn);
        return h.rpc(fn, ...rest);
      },
      from: (table: string) => {
        if (table !== 'user_profiles') throw new Error(`unexpected table ${table}`);
        const ops: Array<[string, unknown[]]> = [];
        h.profileQueries.push(ops);
        const builder: Record<string, unknown> = {};
        for (const m of ['select', 'in']) {
          builder[m] = (...args: unknown[]) => {
            ops.push([m, args]);
            return builder;
          };
        }
        builder.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve()
            .then(() => h.profiles(ops))
            .then(res, rej);
        return builder;
      },
    };
  },
}));

import * as route from './route';

const AUTH = { authorization: 'Bearer cron-secret-for-tests' };
const req = (headers: Record<string, string> = AUTH) =>
  new Request('https://app.example.com/api/cron/release-api-key-pauses', { headers });
const run = async (headers?: Record<string, string>) => {
  const res = await route.GET(req(headers));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const ORG_A = '0f200000-0000-4000-8000-000000000001';
const ORG_B = '0f200000-0000-4000-8000-000000000002';
const ADMIN_1 = '0f200000-0000-4000-8000-0000000000a1';
const ADMIN_2 = '0f200000-0000-4000-8000-0000000000a2';
const key = (n: number) => `0f200000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;

function entry(n: number, over: Record<string, unknown> = {}) {
  return {
    key_id: key(n),
    organization_id: n % 2 ? ORG_A : ORG_B,
    key_prefix: `sk_live_0f2000${String(n).padStart(2, '0')}`,
    paused_at: '2026-12-01T10:00:00+00:00',
    paused_until: '2026-12-01T11:00:00+00:00',
    paused_by: n % 2 ? ADMIN_1 : ADMIN_2,
    ...over,
  };
}
const answer = (released: unknown[], more = false) => ({
  data: { released, count: released.length, more, swept_at: '2026-12-01T11:00:02+00:00' },
  error: null,
});
const PROFILES = {
  data: [
    { id: ADMIN_1, email: 'first-admin@example.test' },
    { id: ADMIN_2, email: 'second-admin@example.test' },
  ],
  error: null,
};

let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  h.env.CRON_SECRET = 'cron-secret-for-tests';
  h.adminThrows = false;
  h.calls = [];
  h.profileQueries = [];
  h.rpc.mockResolvedValue(answer([]));
  h.profiles.mockResolvedValue(PROFILES);
  h.record.mockResolvedValue(true);
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const reports = () =>
  h.report.mock.calls.map(([e, c]) => ({ sentence: (e as Error).message, ...(c as object) }));

describe('the secret', () => {
  it('CRON_SECRET unset: 401, and nothing is called', async () => {
    h.env.CRON_SECRET = undefined;
    await expect(run()).resolves.toEqual({ status: 401, body: { error: 'unauthorized' } });
    expect(h.calls).toEqual([]);
  });

  it('a wrong or missing bearer: 401, and nothing is called', async () => {
    for (const headers of [
      {} as Record<string, string>,
      { authorization: 'Bearer nope' },
      { authorization: 'cron-secret-for-tests' },
    ]) {
      await expect(run(headers)).resolves.toMatchObject({ status: 401 });
    }
    expect(h.calls).toEqual([]);
  });
});

describe('a run', () => {
  it('nothing due: ONE call, no record, no report, 200', async () => {
    await expect(run()).resolves.toEqual({
      status: 200,
      body: {
        ok: true,
        released: 0,
        recorded: 0,
        notRecorded: 0,
        calls: 1,
        stoppedEarly: false,
        stop: null,
        missing: false,
      },
    });
    expect(h.calls).toEqual(['admin_release_due_api_key_pauses']);
    expect(h.rpc).toHaveBeenCalledWith('admin_release_due_api_key_pauses');
    expect(h.record).not.toHaveBeenCalled();
    expect(h.profileQueries).toEqual([]);
    expect(h.report).not.toHaveBeenCalled();
  });

  it('each key released: ONE record by schedule, the admin who paused it as the actor; their emails read once', async () => {
    h.rpc.mockResolvedValueOnce(answer([entry(1), entry(2), entry(3)]));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, released: 3, recorded: 3, notRecorded: 0, calls: 1 });
    expect(h.profileQueries).toHaveLength(1);
    expect(h.profileQueries[0]).toEqual([
      ['select', ['id, email']],
      ['in', ['id', [ADMIN_1, ADMIN_2]]],
    ]);
    expect(h.record.mock.calls.map(([i]) => i)).toEqual(
      [1, 2, 3].map((n) => ({
        actorUserId: n % 2 ? ADMIN_1 : ADMIN_2,
        actorEmail: n % 2 ? 'first-admin@example.test' : 'second-admin@example.test',
        action: 'api_key_released',
        targetOrganizationId: n % 2 ? ORG_A : ORG_B,
        detail: {
          key_id: key(n),
          prefix: `sk_live_0f2000${String(n).padStart(2, '0')}`,
          paused_at: '2026-12-01T10:00:00+00:00',
          paused_until: '2026-12-01T11:00:00+00:00',
          by: 'schedule',
        },
      })),
    );
    expect(h.report).not.toHaveBeenCalled();
  });

  it('`more`: called again until it says no more', async () => {
    h.rpc
      .mockResolvedValueOnce(answer([entry(1)], true))
      .mockResolvedValueOnce(answer([entry(2)], true))
      .mockResolvedValueOnce(answer([entry(3)], false));
    const { body } = await run();
    expect(body).toMatchObject({ released: 3, recorded: 3, calls: 3, stoppedEarly: false });
    expect(h.calls).toHaveLength(3);
  });

  it('at most 10 calls: a run that still has more stops, says so once, and the next run takes the rest', async () => {
    h.rpc.mockImplementation(async () => answer([entry(1)], true));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toMatchObject({ calls: 10, released: 10, stoppedEarly: true, stop: 'call_limit' });
    expect(reports()).toEqual([
      {
        sentence: 'API key pause release stopped: more was due than one run takes.',
        tag: 'cron.release-api-key-pauses',
        level: 'warning',
        extra: { calls: 10, released: 10, stop: 'call_limit' },
      },
    ]);
  });

  it('no call starts after 20 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-01T11:00:00Z'));
    h.rpc.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 15_000);
      return answer([], true);
    });
    const { body } = await run();
    expect(body).toMatchObject({ calls: 2, stop: 'time_limit' });
    expect(reports()[0]!.sentence).toBe(
      'API key pause release stopped: the run reached its time limit.',
    );
  });

  it('a busy call (55P03) is tried again; three in a row end the run, said once', async () => {
    const busy = {
      data: null,
      error: { code: '55P03', message: 'canceling statement due to lock timeout' },
    };
    h.rpc.mockResolvedValueOnce(busy).mockResolvedValueOnce(answer([entry(1)]));
    await expect(run()).resolves.toMatchObject({ status: 200, body: { calls: 2, released: 1 } });
    h.rpc.mockReset();
    h.calls = [];
    h.report.mockClear();
    h.rpc.mockResolvedValue(busy);
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toMatchObject({ calls: 3, released: 0, stop: 'busy' });
    expect(reports().map((r) => r.sentence)).toEqual([
      'API key pause release stopped: the keys stayed busy.',
    ]);
  });

  it('the function missing (42883, PGRST202): 200, `missing`, reported once as a warning', async () => {
    for (const code of ['42883', 'PGRST202']) {
      h.report.mockClear();
      h.rpc.mockResolvedValueOnce({ data: null, error: { code, message: 'x' } });
      await expect(run()).resolves.toMatchObject({
        status: 200,
        body: { ok: false, missing: true },
      });
      expect(reports()).toEqual([
        {
          sentence: 'API key pause release: the release function is missing.',
          tag: 'cron.release-api-key-pauses',
          level: 'warning',
          extra: { calls: 1 },
        },
      ]);
    }
  });

  it('a failure (an error with a code, a throw, an answer that cannot be read, no client): 500, reported, never thrown; what was released before it is still recorded', async () => {
    const cases: Array<[() => void, string]> = [
      [
        () =>
          h.rpc.mockResolvedValueOnce(answer([entry(1)], true)).mockResolvedValueOnce({
            data: null,
            error: { code: '42501', message: 'raw database text' },
          }),
        '42501',
      ],
      [() => h.rpc.mockRejectedValueOnce(new Error('socket hang up')), 'no_answer'],
      [
        () => h.rpc.mockResolvedValueOnce({ data: { released: 'x', more: false }, error: null }),
        'answer_unreadable',
      ],
      [() => h.rpc.mockResolvedValueOnce({ data: null, error: null }), 'answer_unreadable'],
      [() => (h.adminThrows = true), 'client'],
    ];
    for (const [arrange, code] of cases) {
      h.report.mockClear();
      h.record.mockClear();
      h.rpc.mockReset();
      h.rpc.mockResolvedValue(answer([]));
      h.adminThrows = false;
      arrange();
      const res = await run();
      expect(res.status).toBe(500);
      expect(res.body.error).toBe('internal_error');
      expect(reports()[0]).toEqual({
        sentence: 'API key pause release: a call of the release function failed.',
        tag: 'cron.release-api-key-pauses',
        level: 'error',
        extra: expect.objectContaining({ code }),
      });
      if (code === '42501') {
        expect(res.body).toMatchObject({ released: 1, recorded: 1 });
        expect(h.record).toHaveBeenCalledTimes(1);
      }
    }
    expect(JSON.stringify(h.report.mock.calls)).not.toContain('raw database text');
  });

  it("a record that cannot be written (the admin's profile gone, the trail refusing, an entry without its admin): counted, reported once; the keys stay released and the answer is 200", async () => {
    h.rpc.mockResolvedValueOnce(
      answer([entry(1), entry(2), entry(3, { paused_by: null }), 'nonsense']),
    );
    h.profiles.mockResolvedValueOnce({
      data: [{ id: ADMIN_1, email: 'first-admin@example.test' }],
      error: null,
    });
    h.record.mockResolvedValueOnce(false);
    const { status, body } = await run();
    expect(status).toBe(200);
    // entry 1: refused by the trail; entry 2: no profile; entry 3 and the string: unreadable.
    expect(body).toMatchObject({ released: 4, recorded: 0, notRecorded: 4 });
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(reports()).toEqual([
      {
        sentence: 'API key pause release: released keys whose record could not be written.',
        tag: 'cron.release-api-key-pauses',
        level: 'warning',
        extra: { released: 4, notRecorded: 4 },
      },
    ]);
  });

  it('a profile read that fails: no record is written with a made-up actor', async () => {
    h.rpc.mockResolvedValueOnce(answer([entry(1)]));
    h.profiles.mockRejectedValueOnce(new Error('socket hang up'));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toMatchObject({ released: 1, recorded: 0, notRecorded: 1 });
    expect(h.record).not.toHaveBeenCalled();
  });

  it('no report and no log line names a key, a prefix, an organization or an account', async () => {
    h.rpc
      .mockResolvedValueOnce(answer([entry(1), entry(2, { paused_by: null })], true))
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'x' } });
    h.record.mockResolvedValue(false);
    await run();
    const said = JSON.stringify([h.report.mock.calls, info.mock.calls]);
    for (const secret of [
      key(1),
      key(2),
      'sk_live_0f2000',
      ORG_A,
      ORG_B,
      ADMIN_1,
      ADMIN_2,
      'example.test',
    ]) {
      expect(said).not.toContain(secret);
    }
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toBe('[cron.release-api-key-pauses]');
  });
});

describe('the route and its schedule', () => {
  it('the route exports what Next reads', () => {
    expect(route.runtime).toBe('nodejs');
    expect(route.dynamic).toBe('force-dynamic');
    expect(route.maxDuration).toBe(60);
  });

  it('vercel.json runs it every 5 minutes, on minutes ending 0 and 5 (clear of the migration push slots)', () => {
    const vercel = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../../../../vercel.json'), 'utf8'),
    ) as { crons: Array<{ path: string; schedule: string }> };
    expect(vercel.crons.filter((c) => c.path === '/api/cron/release-api-key-pauses')).toEqual([
      { path: '/api/cron/release-api-key-pauses', schedule: '*/5 * * * *' },
    ]);
  });
});
