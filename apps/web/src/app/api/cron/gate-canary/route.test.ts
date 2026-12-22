// @vitest-environment node
// Re-pinned by web/gate-canary-min-writes
// Re-pinned by web/gate-canary-min-all
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The gate canary cron: CRON_SECRET fail-closed, then the signed-out request
 * the health route sends, the X-SP-Gate header read and compared with
 * MIN_GATE_STAGE. Nothing is reported when the header is the expected word or
 * a later one. A header absent on an answer asks for ONE reload through the
 * service client, waits three seconds, looks again and reports "healed" or
 * "still off". Every other bad state is reported; no reload for them.
 *
 * Every value here is made up: the secret, the address and the keys.
 */

const CRON_VALUE = ['cron', 'value', 'for', 'tests'].join('-');
const ANON_VALUE = ['anon', 'value', 'for', 'tests'].join('-');
const API = 'http://api.example.test';

const h = vi.hoisted(() => ({
  env: {
    CRON_SECRET: '' as string,
    NEXT_PUBLIC_SUPABASE_URL: 'http://api.example.test',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: '' as string,
  },
  report: vi.fn(async (_err: unknown, _ctx: unknown) => undefined),
  rpc: vi.fn(async (_fn: string) => ({ error: null as null | { code: string } })),
  admin: vi.fn(),
}));

vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    h.admin();
    return { rpc: h.rpc };
  },
}));

import { GET } from './route';

type Answer = { status: number; header: string | null } | 'throw';

/** What the Data API answers to each probe, in order (the last one repeats). */
let answers: Answer[] = [];
let seen: { url: string; method: string; headers: Record<string, string> }[] = [];

function stubFetch() {
  vi.stubGlobal('fetch', async (input: unknown, init?: { method?: string; headers?: HeadersInit }) => {
    const url = typeof input === 'string' ? input : String((input as { url?: string }).url ?? input);
    const hdrs: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (hdrs[k] = v));
    seen.push({ url, method: init?.method ?? 'GET', headers: hdrs });
    const a = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (a === 'throw') throw new Error('made-up network failure');
    const headers = new Headers({ 'content-range': '*/0' });
    if (a.header !== null) headers.set('x-sp-gate', a.header);
    return new Response(null, { status: a.status, headers });
  });
}

function request(authorization?: string) {
  return new Request('http://localhost/api/cron/gate-canary', {
    headers: authorization ? { authorization } : {},
  });
}

/** Runs the route to its answer, moving the three-second wait along. */
async function run() {
  const p = GET(request(`Bearer ${CRON_VALUE}`));
  await vi.advanceTimersByTimeAsync(3_000);
  const res = await p;
  return { res, body: (await res.json()) as Record<string, unknown> };
}

const reports = () => h.report.mock.calls.map(([e, c]) => ({ message: (e as Error).message, ctx: c as { tag: string; level: string } }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  h.env.CRON_SECRET = CRON_VALUE;
  h.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON_VALUE;
  h.report.mockClear();
  h.rpc.mockReset();
  h.rpc.mockResolvedValue({ error: null });
  h.admin.mockClear();
  answers = [{ status: 200, header: 'all' }];
  seen = [];
  stubFetch();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the secret', () => {
  it('fails closed with no CRON_SECRET: 401, no request, no report', async () => {
    h.env.CRON_SECRET = '';
    const res = await GET(request(`Bearer ${CRON_VALUE}`));
    expect(res.status).toBe(401);
    expect(seen).toEqual([]);
    expect(h.report).not.toHaveBeenCalled();
  });

  it.each([undefined, 'Bearer wrong-value', CRON_VALUE, `bearer ${CRON_VALUE}`])(
    'refuses %j with 401 before any request',
    async (auth) => {
      const res = await GET(request(auth));
      expect(res.status).toBe(401);
      expect(seen).toEqual([]);
      expect(h.admin).not.toHaveBeenCalled();
      expect(h.report).not.toHaveBeenCalled();
    },
  );
});

describe('the request', () => {
  it('is the health route\'s: the publishable key, organizations, head, limit 0, no account', async () => {
    const { res } = await run();
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    const r = seen[0]!;
    expect(r.method).toBe('HEAD');
    expect(r.url.startsWith(`${API}/rest/v1/organizations?`)).toBe(true);
    expect(r.url).toContain('limit=0');
    expect(r.headers['apikey']).toBe(ANON_VALUE);
    expect(r.headers['authorization']).toBe(`Bearer ${ANON_VALUE}`);
  });
});

describe('every header state', () => {
  it.each(['all'])('the expected word or later (%s): nothing reported, 200', async (word) => {
    answers = [{ status: 200, header: word }];
    const { res, body } = await run();
    expect(res.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(h.report).not.toHaveBeenCalled();
    expect(h.admin).not.toHaveBeenCalled();
    expect(seen).toHaveLength(1);
  });

  it.each(['report', 'writes'])('%s: a stage below the expected all is reported as an error, 503, no reload', async (word) => {
    answers = [{ status: 200, header: word }];
    const { res, body } = await run();
    expect(res.status).toBe(503);
    expect(body.status).toBe('alarm');
    expect(body.state).toBe('below');
    expect(body.min).toBe('all');
    expect(reports()).toEqual([
      {
        message: `Security gate canary: stage below the expected all (${word})`,
        ctx: expect.objectContaining({ tag: 'cron.gate-canary', level: 'error' }),
      },
    ]);
    expect(h.admin).not.toHaveBeenCalled();
    expect(seen).toHaveLength(1);
  });

  it.each(['report;catalog', 'writes;blind', 'all;error'])('%s: reported as an error, 503', async (value) => {
    answers = [{ status: 200, header: value }];
    const { res, body } = await run();
    expect(res.status).toBe(503);
    expect(body.status).toBe('alarm');
    expect(reports()).toEqual([
      { message: `Security gate canary: ${value}`, ctx: expect.objectContaining({ tag: 'cron.gate-canary', level: 'error' }) },
    ]);
    expect(h.admin).not.toHaveBeenCalled();
    expect(seen).toHaveLength(1);
  });

  it.each(['off', 'nonsense'])('%s: reported as an error', async (value) => {
    answers = [{ status: 200, header: value }];
    const { res } = await run();
    expect(res.status).toBe(503);
    expect(reports()).toHaveLength(1);
    expect(reports()[0]!.ctx.level).toBe('error');
    expect(h.admin).not.toHaveBeenCalled();
  });

  it.each([500, 503])('a %i answer: reported as a warning', async (status) => {
    answers = [{ status, header: null }];
    const { res, body } = await run();
    expect(res.status).toBe(503);
    expect(body.status).toBe('unreachable');
    expect(reports()).toHaveLength(1);
    expect(reports()[0]!.ctx.level).toBe('warning');
    expect(reports()[0]!.message).toContain('did not answer');
    expect(h.admin).not.toHaveBeenCalled();
  });

  it('no answer at all: reported as a warning', async () => {
    answers = ['throw'];
    const { body } = await run();
    expect(body.status).toBe('unreachable');
    expect(reports()).toHaveLength(1);
    expect(reports()[0]!.ctx.level).toBe('warning');
    expect(h.admin).not.toHaveBeenCalled();
  });
});

describe('the probe itself is refused', () => {
  it.each([401, 403, 404, 406])(
    'a %i answer with no header: a warning that names the status, 503',
    async (status) => {
      answers = [{ status, header: null }];
      const { res, body } = await run();
      expect(res.status).toBe(503);
      expect(body.status).toBe('refused');
      expect(body.state).toBe('refused');
      expect(seen).toHaveLength(1);
      expect(h.admin).not.toHaveBeenCalled();
      expect(h.rpc).not.toHaveBeenCalled();
      const r = reports();
      expect(r).toHaveLength(1);
      expect(r[0]!.ctx.level).toBe('warning');
      expect(r[0]!.message).toContain(String(status));
    },
  );

  it('a 200 with no header is still absent: one reload is asked for, and a header that stays away is an error', async () => {
    answers = [{ status: 200, header: null }];
    const { body } = await run();
    expect(body.status).toBe('still_off');
    expect(body.state).toBe('absent');
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(reports()[0]!.ctx.level).toBe('error');
  });
});

describe('the header is absent', () => {
  it('asks for one reload, waits three seconds, looks again; back: reports healed (a warning), 200', async () => {
    answers = [
      { status: 200, header: null },
      { status: 200, header: 'all' },
    ];
    const p = GET(request(`Bearer ${CRON_VALUE}`));
    await vi.advanceTimersByTimeAsync(2_900);
    expect(seen).toHaveLength(1); // still waiting
    await vi.advanceTimersByTimeAsync(100);
    const res = await p;
    const body = (await res.json()) as Record<string, unknown>;
    expect(h.rpc.mock.calls).toEqual([['request_api_config_reload']]);
    expect(seen).toHaveLength(2);
    expect(res.status).toBe(200);
    expect(body.status).toBe('healed');
    expect(reports()).toEqual([
      { message: 'Security gate canary: healed', ctx: expect.objectContaining({ tag: 'cron.gate-canary', level: 'warning' }) },
    ]);
  });

  it('still absent after the reload: reports still off (an error), 503, one reload only', async () => {
    answers = [{ status: 200, header: null }];
    const { res, body } = await run();
    expect(res.status).toBe(503);
    expect(body.status).toBe('still_off');
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(2);
    expect(reports()).toEqual([
      { message: 'Security gate canary: still off', ctx: expect.objectContaining({ tag: 'cron.gate-canary', level: 'error' }) },
    ]);
  });

  it('a reload that fails (the function missing) is no reason to skip the second look; the code is reported', async () => {
    h.rpc.mockResolvedValue({ error: { code: '42883' } });
    answers = [{ status: 200, header: null }];
    const { body } = await run();
    expect(body.reload).toBe('42883');
    expect(seen).toHaveLength(2);
    expect(reports()[0]!.message).toBe('Security gate canary: still off');
    expect(JSON.stringify(h.report.mock.calls)).toContain('42883');
  });

  it('a reload that throws (no service key) is the same', async () => {
    h.rpc.mockRejectedValue(new Error('made-up'));
    answers = [{ status: 200, header: null }];
    const { body } = await run();
    expect(body.reload).toBe('error');
    expect(reports()[0]!.message).toBe('Security gate canary: still off');
  });

  it('absent first, then a flag: still off, and the second state is named', async () => {
    answers = [
      { status: 200, header: null },
      { status: 200, header: 'report;catalog' },
    ];
    await run();
    expect(reports()).toHaveLength(1);
    expect(reports()[0]!.message).toBe('Security gate canary: still off');
    expect(JSON.stringify(h.report.mock.calls)).toContain('report;catalog');
  });

  it('the answer holds no key and no secret', async () => {
    answers = [{ status: 200, header: null }];
    const { body } = await run();
    const text = JSON.stringify(body) + JSON.stringify(h.report.mock.calls);
    expect(text).not.toContain(CRON_VALUE);
    expect(text).not.toContain(ANON_VALUE);
  });
});

describe('the files', () => {
  const root = path.resolve(__dirname, '../../../../..');

  it('vercel.json schedules the route every 5 minutes, once', () => {
    const cfg = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8')) as {
      crons: { path: string; schedule: string }[];
    };
    expect(cfg.crons.filter((c) => c.path === '/api/cron/gate-canary')).toEqual([
      { path: '/api/cron/gate-canary', schedule: '*/5 * * * *' },
    ]);
  });

  it('the route exports only what Next reads', async () => {
    const mod = await import('./route');
    expect(Object.keys(mod).sort()).toEqual(['GET', 'dynamic', 'maxDuration', 'runtime']);
  });
});
