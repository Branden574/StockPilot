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
 * `api_key_released { key_id, prefix, paused_at, paused_until, paused_by,
 * by: 'schedule', reason }` with the admin who paused it as the actor, taken
 * from the key's own pause record (a gone account keeps its stamp), else from
 * their profile, each read tried once more; an actor is never made up: a key
 * with none is counted, reported and listed by its id; a record is inserted
 * once (a refusal or a lost answer is counted, never inserted again); the key
 * stays released; the function missing answers 200 with `missing`; any other
 * failure is reported and answered 500; the route never throws; every report
 * is a fixed sentence with counts and a code, never a key, a prefix, an
 * organization or an account (the answer and the log line list unrecorded
 * keys by id only); vercel.json runs it every 5 minutes.
 *
 * The function's answers are made up here as 0486 defines them. Made-up
 * organizations, keys and accounts only.
 */

const h = vi.hoisted(() => ({
  env: { CRON_SECRET: 'cron-secret-for-tests' as string | undefined },
  rpc: vi.fn(),
  profiles: vi.fn(),
  pauseRecords: vi.fn(),
  outcome: vi.fn((_input: unknown): 'written' | 'refused' | 'no_answer' => 'written'),
  record: vi.fn(async (input: { onOutcome?: (o: string) => void }) => {
    const o = h.outcome(input);
    input.onOutcome?.(o);
    return o === 'written';
  }),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  adminThrows: false,
  calls: [] as string[],
  profileQueries: [] as Array<Array<[string, unknown[]]>>,
  recordQueries: [] as Array<Array<[string, unknown[]]>>,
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
        const profiles = table === 'user_profiles';
        if (!profiles && table !== 'platform_admin_audit') {
          throw new Error(`unexpected table ${table}`);
        }
        const ops: Array<[string, unknown[]]> = [];
        (profiles ? h.profileQueries : h.recordQueries).push(ops);
        const read = profiles ? h.profiles : h.pauseRecords;
        const builder: Record<string, unknown> = {};
        for (const m of ['select', 'in', 'eq', 'order', 'limit']) {
          builder[m] = (...args: unknown[]) => {
            ops.push([m, args]);
            return builder;
          };
        }
        builder.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve()
            .then(() => read(ops))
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

const STAMP = '2026-11-20T09:00:00+00:00';
/** The key's own pause record, as the console writes it (0486 era). */
function pauseRecord(n: number, over: Record<string, unknown> = {}) {
  const by = n % 2 ? ADMIN_1 : ADMIN_2;
  return {
    actor_user_id: by,
    actor_email: n % 2 ? 'first-admin@example.test' : 'second-admin@example.test',
    deleted_users: null,
    detail: { key_id: key(n), paused_by: by, paused_at: '2026-12-01T10:00:00+00:00' },
    ...over,
  };
}
/** The pause records of the key a query asks for (its detail->>key_id). */
function recordsByKey(rows: Record<number, unknown[]>) {
  return (ops: Array<[string, unknown[]]>) => {
    const k = ops.find(([m, a]) => m === 'eq' && a[0] === 'detail->>key_id')?.[1][1];
    const n = Object.keys(rows)
      .map(Number)
      .find((i) => key(i) === k);
    return { data: n === undefined ? [] : rows[n], error: null };
  };
}
const REASON = 'Released by the schedule: the pause this admin set reached its end.';
const released = (n: number, actor: Record<string, unknown>) => ({
  ...actor,
  action: 'api_key_released',
  targetOrganizationId: n % 2 ? ORG_A : ORG_B,
  detail: {
    key_id: key(n),
    prefix: `sk_live_0f2000${String(n).padStart(2, '0')}`,
    paused_at: '2026-12-01T10:00:00+00:00',
    paused_until: '2026-12-01T11:00:00+00:00',
    paused_by: n % 2 ? ADMIN_1 : ADMIN_2,
    by: 'schedule',
    reason: REASON,
  },
  onOutcome: expect.any(Function),
});

let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  h.env.CRON_SECRET = 'cron-secret-for-tests';
  h.adminThrows = false;
  h.calls = [];
  h.profileQueries = [];
  h.recordQueries = [];
  h.rpc.mockResolvedValue(answer([]));
  h.profiles.mockResolvedValue(PROFILES);
  h.pauseRecords.mockImplementation(
    recordsByKey({ 1: [pauseRecord(1)], 2: [pauseRecord(2)], 3: [pauseRecord(3)] }),
  );
  h.outcome.mockReturnValue('written');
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
        unattributed: 0,
        unconfirmed: 0,
        notRecordedKeys: [],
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

  it("each key released: ONE record by schedule, the actor and email from the key's own pause record; no profile read", async () => {
    h.rpc.mockResolvedValueOnce(answer([entry(1), entry(2), entry(3)]));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, released: 3, recorded: 3, notRecorded: 0, calls: 1 });
    expect(h.recordQueries[0]).toEqual([
      ['select', ['actor_user_id, actor_email, deleted_users, detail']],
      ['eq', ['target_organization_id', ORG_A]],
      ['eq', ['action', 'api_key_paused']],
      ['eq', ['detail->>key_id', key(1)]],
      ['order', ['created_at', { ascending: false }]],
      ['limit', [5]],
    ]);
    expect(h.profileQueries).toEqual([]);
    expect(h.record.mock.calls.map(([i]) => i)).toEqual(
      [1, 2, 3].map((n) =>
        released(n, {
          actorUserId: n % 2 ? ADMIN_1 : ADMIN_2,
          actorEmail: n % 2 ? 'first-admin@example.test' : 'second-admin@example.test',
        }),
      ),
    );
    expect(h.report).not.toHaveBeenCalled();
  });

  it('a pausing admin whose account is gone: recorded with no id and the stamp and email of their pause record (never made up)', async () => {
    h.rpc.mockResolvedValueOnce(answer([entry(1)]));
    h.pauseRecords.mockImplementation(
      recordsByKey({
        1: [
          // A newer record by someone else is not taken.
          pauseRecord(1, { actor_user_id: ADMIN_2, actor_email: 'second-admin@example.test' }),
          pauseRecord(1, {
            actor_user_id: null,
            deleted_users: { actor_user_id: STAMP },
          }),
        ],
      }),
    );
    h.profiles.mockResolvedValue({ data: [], error: null });
    const { body } = await run();
    expect(body).toMatchObject({ released: 1, recorded: 1, notRecorded: 0, unattributed: 0 });
    expect(h.record.mock.calls.map(([i]) => i)).toEqual([
      released(1, {
        actorUserId: null,
        actorDeletedAt: STAMP,
        actorEmail: 'first-admin@example.test',
      }),
    ]);
    expect(h.profileQueries).toEqual([]);
  });

  it('a gone account matches only by its pause record naming the same admin and carrying a stamp', async () => {
    h.rpc.mockResolvedValueOnce(answer([entry(1)]));
    h.pauseRecords.mockImplementation(
      recordsByKey({
        1: [
          // No stamp: not taken.
          pauseRecord(1, { actor_user_id: null }),
          // Stamped, but its pause was by someone else: not taken.
          pauseRecord(1, {
            actor_user_id: null,
            deleted_users: { actor_user_id: STAMP },
            detail: { key_id: key(1), paused_by: ADMIN_2 },
          }),
        ],
      }),
    );
    const { body } = await run();
    // Fell back to the profile, which still exists here.
    expect(h.profileQueries).toHaveLength(1);
    expect(h.profileQueries[0]).toEqual([
      ['select', ['id, email']],
      ['in', ['id', [ADMIN_1]]],
    ]);
    expect(body).toMatchObject({ recorded: 1 });
    expect(h.record.mock.calls[0]![0]).toMatchObject({
      actorUserId: ADMIN_1,
      actorEmail: 'first-admin@example.test',
    });
  });

  it('a pause record read that fails is tried once more; failing twice falls back to the profile, read once for the run', async () => {
    h.rpc.mockResolvedValueOnce(answer([entry(1), entry(3)]));
    let n = 0;
    h.pauseRecords.mockImplementation(async (ops: Array<[string, unknown[]]>) => {
      n += 1;
      // key 1: fails then answers; key 3: fails twice.
      const k = ops.find(([m, a]) => m === 'eq' && a[0] === 'detail->>key_id')?.[1][1];
      if (k === key(1)) {
        return n <= 2
          ? { data: null, error: { code: '57014' } }
          : { data: [pauseRecord(1)], error: null };
      }
      throw new Error('socket hang up');
    });
    const { body } = await run();
    expect(body).toMatchObject({ released: 2, recorded: 2, notRecorded: 0 });
    expect(h.recordQueries).toHaveLength(4);
    expect(h.profileQueries).toHaveLength(1);
    expect(h.record).toHaveBeenCalledTimes(2);
  });

  it('a profile read that fails is tried once more', async () => {
    h.rpc.mockResolvedValueOnce(answer([entry(1)]));
    h.pauseRecords.mockResolvedValue({ data: [], error: null });
    h.profiles.mockRejectedValueOnce(new Error('socket hang up'));
    const { body } = await run();
    expect(h.profileQueries).toHaveLength(2);
    expect(body).toMatchObject({ recorded: 1 });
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

  it('no actor at all (no pause record names them, no profile): NOT recorded, reported as an error with the count, the key listed by id; never a made-up actor', async () => {
    h.rpc.mockResolvedValueOnce(answer([entry(1), entry(2)]));
    h.pauseRecords.mockImplementation(recordsByKey({ 2: [pauseRecord(2)] }));
    h.profiles.mockRejectedValue(new Error('socket hang up'));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      released: 2,
      recorded: 1,
      notRecorded: 1,
      unattributed: 1,
      notRecordedKeys: [key(1)],
    });
    expect(h.profileQueries).toHaveLength(2);
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(reports()).toEqual([
      {
        sentence:
          'API key pause release: released keys with no actor for their record; see the run log for their ids.',
        tag: 'cron.release-api-key-pauses',
        level: 'error',
        extra: { released: 2, unattributed: 1 },
      },
    ]);
    expect(JSON.parse(info.mock.calls[0]![1] as string)).toMatchObject({
      unattributed: 1,
      notRecordedKeys: [key(1)],
    });
  });

  it('a record refused or without an answer is inserted ONCE (never again: one that landed is not written twice); counted, listed, reported; entries without their admin are unreadable', async () => {
    h.rpc.mockResolvedValueOnce(
      answer([entry(1), entry(2), entry(3, { paused_by: null }), 'nonsense']),
    );
    h.outcome.mockReturnValueOnce('refused').mockReturnValueOnce('no_answer');
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      released: 4,
      recorded: 0,
      notRecorded: 4,
      unconfirmed: 1,
      unattributed: 0,
      notRecordedKeys: [key(1), key(2)],
    });
    expect(h.record).toHaveBeenCalledTimes(2);
    expect(reports()).toEqual([
      {
        sentence: 'API key pause release: released keys whose record could not be written.',
        tag: 'cron.release-api-key-pauses',
        level: 'warning',
        extra: { released: 4, notWritten: 2, unconfirmed: 1, unreadable: 2 },
      },
    ]);
  });

  it('no report names a key; no report and no log line names a prefix, an organization or an account (the log lists unrecorded keys by id only)', async () => {
    h.rpc
      .mockResolvedValueOnce(answer([entry(1), entry(2, { paused_by: null })], true))
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'x' } });
    h.outcome.mockReturnValue('refused');
    await run();
    expect(JSON.stringify(h.report.mock.calls)).not.toContain(key(1));
    const said = JSON.stringify([h.report.mock.calls, info.mock.calls]);
    expect(said).not.toContain(key(2));
    for (const secret of ['sk_live_0f2000', ORG_A, ORG_B, ADMIN_1, ADMIN_2, 'example.test']) {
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
