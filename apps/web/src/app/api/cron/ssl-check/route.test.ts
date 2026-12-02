// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

/**
 * The daily certificate check also asks for the upload scanner's rebuild
 * (server/security/scanner-library-refresh.ts), as a step of its own: only
 * after the cron secret is checked, one POST to the stored deploy hook with
 * buildCache=false, its result in fixed words under `scannerLibraryRefresh`,
 * and the certificate's own answer and status the same whatever the step says.
 * The hook's address is a secret: it is never answered, logged or reported.
 *
 * Every value here is made up: the secret, the app's host and the hook.
 */

const CRON_VALUE = ['cron', 'value', 'for', 'tests'].join('-');
const HOOK_PATH = '/v1/integrations/deploy/prj_made_up/made_up_hook';
const HOOK = `https://api.vercel.com${HOOK_PATH}`;

const NOW = Date.UTC(2026, 11, 1, 9, 0);
const VALID_TO_LATER = 'Mon, 01 Mar 2027 12:00:00 GMT';
const VALID_TO_SOON = 'Thu, 10 Dec 2026 12:00:00 GMT';

type CertMode = 'ok' | 'expiring' | 'error';

const h = vi.hoisted(() => ({
  env: {
    CRON_SECRET: '' as string,
    NEXT_PUBLIC_APP_URL: 'https://app.example.test',
    SCANNER_LIBRARY_REFRESH_HOOK_URL: '' as string,
  },
  report: vi.fn(async (_err: unknown, _ctx: unknown) => undefined),
  cert: { mode: 'ok' as 'ok' | 'expiring' | 'error', validTo: '' },
}));

vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
// The exit-address list step has tests of its own
// (server/security/anonymizing-network-list.test.ts): here it answers at once.
const listRefresh = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true as const, entries: 1234 })),
);
vi.mock('@/server/security/anonymizing-network-list-refresh', () => ({
  refreshAnonymizingNetworkList: listRefresh,
}));
// The certificate check's TLS handshake, answered in a microtask.
vi.mock('node:tls', () => ({
  connect: (_opts: unknown, onConnect: () => void) => {
    const handlers: Record<string, (err: Error) => void> = {};
    const socket = {
      on(event: string, fn: (err: Error) => void) {
        handlers[event] = fn;
        return socket;
      },
      getPeerCertificate: () => ({ valid_to: h.cert.validTo }),
      end() {},
      destroy() {},
    };
    queueMicrotask(() => {
      if (h.cert.mode === 'error') handlers.error?.(new Error('made-up handshake failure'));
      else onConnect();
    });
    return socket;
  },
}));

import { SCANNER_REFRESH_TIMEOUT_MS } from '@/server/security/scanner-library-refresh';

import { GET } from './route';

/** What the certificate check answers on its own, for each way it can end. */
const HOST_ANSWERS: Record<CertMode, { body: Record<string, unknown>; status: number }> = {
  ok: {
    body: { host: 'app.example.test', validTo: VALID_TO_LATER, daysLeft: 90, status: 'ok' },
    status: 200,
  },
  expiring: {
    body: { host: 'app.example.test', validTo: VALID_TO_SOON, daysLeft: 9, status: 'expiring' },
    status: 200,
  },
  error: {
    body: { host: 'app.example.test', validTo: null, daysLeft: null, status: 'error' },
    status: 500,
  },
};
const CERT_MODES: CertMode[] = ['ok', 'expiring', 'error'];

const req = (headers: Record<string, string> = { authorization: `Bearer ${CRON_VALUE}` }) =>
  new Request('https://app.example.test/api/cron/ssl-check', { headers });

/** A hook answer whose body would say something if read: only its status may be used. */
function hookAnswer(status: number) {
  return {
    status,
    ok: status >= 200 && status < 300,
    body: { cancel: vi.fn(async () => undefined) },
    json: vi.fn(async () => ({ job: { id: 'made_up_job' } })),
    text: vi.fn(async () => '{"job":{"id":"made_up_job"}}'),
  };
}

let fetchSpy: ReturnType<typeof vi.fn>;
const consoleSpies: MockInstance[] = [];

function setCert(mode: CertMode) {
  h.cert.mode = mode;
  h.cert.validTo = mode === 'ok' ? VALID_TO_LATER : mode === 'expiring' ? VALID_TO_SOON : '';
}

/** The reports of the scanner step (the certificate check reports under its own tag). */
function stepReports() {
  return h.report.mock.calls.filter(
    ([, ctx]) => (ctx as { tag?: string }).tag === 'cron.scanner-library-refresh',
  );
}

/** Everything a report could carry, as text: the error's message and stack and the context. */
function reportText(call: unknown[]): string {
  const [err, ctx] = call as [Error, unknown];
  return [err.message, err.stack ?? '', JSON.stringify(ctx)].join('\n');
}

/** The answer, its text, and its body without the step's key. */
async function run(mode: CertMode) {
  setCert(mode);
  const res = await GET(req());
  const text = await res.text();
  const body = JSON.parse(text) as Record<string, unknown>;
  const { scannerLibraryRefresh, signInNetworkList, ...hostBody } = body;
  return { res, text, scannerLibraryRefresh, signInNetworkList, hostBody };
}

function expectHostAnswerUnchanged(
  mode: CertMode,
  got: { res: Response; hostBody: Record<string, unknown> },
) {
  expect(got.res.status).toBe(HOST_ANSWERS[mode].status);
  expect(got.hostBody).toEqual(HOST_ANSWERS[mode].body);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  h.env.CRON_SECRET = CRON_VALUE;
  h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = '';
  h.report.mockClear();
  listRefresh.mockClear();
  listRefresh.mockImplementation(async () => ({ ok: true as const, entries: 1234 }));
  fetchSpy = vi.fn(async () => hookAnswer(201));
  vi.stubGlobal('fetch', fetchSpy);
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    consoleSpies.push(vi.spyOn(console, level).mockImplementation(() => {}));
  }
});

afterEach(() => {
  // Nothing printed anywhere names the hook.
  for (const spy of consoleSpies) {
    for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain('made_up_hook');
    spy.mockRestore();
  }
  consoleSpies.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('GET /api/cron/ssl-check: the secret check comes first', () => {
  it('refuses a request without the secret and sends nothing', async () => {
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
    const res = await GET(req({ authorization: 'Bearer wrong' }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(listRefresh).not.toHaveBeenCalled();
  });

  it('refuses every request while the secret is unset and sends nothing', async () => {
    h.env.CRON_SECRET = '';
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(listRefresh).not.toHaveBeenCalled();
  });
});

describe.each(CERT_MODES)('GET /api/cron/ssl-check, certificate %s: the exit-address list step', (mode) => {
  it('refreshes the list once and answers its fixed-words result', async () => {
    const got = await run(mode);
    expect(listRefresh).toHaveBeenCalledTimes(1);
    expect(got.signInNetworkList).toEqual({ ok: true, entries: 1234 });
    expectHostAnswerUnchanged(mode, got);
  });

  it('a failed refresh changes nothing else in the answer', async () => {
    listRefresh.mockImplementation(async () => ({ ok: false, reason: 'unreachable' }) as never);
    const got = await run(mode);
    expect(got.signInNetworkList).toEqual({ ok: false, reason: 'unreachable' });
    expectHostAnswerUnchanged(mode, got);
  });

  it('with no stored copy table yet (web ahead of its migration), a plain no_store and nothing else changes', async () => {
    listRefresh.mockImplementation(async () => ({ ok: false, reason: 'no_store' }) as never);
    const got = await run(mode);
    expect(got.signInNetworkList).toEqual({ ok: false, reason: 'no_store' });
    expectHostAnswerUnchanged(mode, got);
  });
});

describe.each(CERT_MODES)('GET /api/cron/ssl-check, certificate %s: the scanner rebuild step', (mode) => {
  it('sends nothing and reports nothing while the hook is unset', async () => {
    const got = await run(mode);
    expect(got.scannerLibraryRefresh).toEqual({ ok: false, reason: 'not_configured' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(stepReports()).toHaveLength(0);
    expectHostAnswerUnchanged(mode, got);
  });

  it('POSTs once to the hook with buildCache=false, no body, no headers, no redirect', async () => {
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
    const answer = hookAnswer(201);
    fetchSpy.mockResolvedValueOnce(answer);
    const got = await run(mode);

    expect(got.scannerLibraryRefresh).toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(`${HOOK}?buildCache=false`);
    expect(init).toEqual({
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: expect.any(AbortSignal),
    });
    expect(init.headers).toBeUndefined();
    expect(init.body).toBeUndefined();
    // The answer's body is discarded, never read.
    expect(answer.body.cancel).toHaveBeenCalledTimes(1);
    expect(answer.json).not.toHaveBeenCalled();
    expect(answer.text).not.toHaveBeenCalled();
    expect(stepReports()).toHaveLength(0);
    expect(got.text).not.toContain('made_up_hook');
    expectHostAnswerUnchanged(mode, got);
  });

  it.each([200, 202])('takes %s as success', async (status) => {
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
    fetchSpy.mockResolvedValueOnce(hookAnswer(status));
    const got = await run(mode);
    expect(got.scannerLibraryRefresh).toEqual({ ok: true });
    expect(stepReports()).toHaveLength(0);
    expectHostAnswerUnchanged(mode, got);
  });

  it('keeps a query the stored address already has, and sets buildCache=false on it', async () => {
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = `${HOOK}?teamId=team_made_up&buildCache=true`;
    const got = await run(mode);
    expect(got.scannerLibraryRefresh).toEqual({ ok: true });
    const url = new URL(String(fetchSpy.mock.calls[0]?.[0]));
    expect(url.origin + url.pathname).toBe(HOOK);
    expect(url.searchParams.get('teamId')).toBe('team_made_up');
    expect(url.searchParams.getAll('buildCache')).toEqual(['false']);
    expectHostAnswerUnchanged(mode, got);
  });

  it.each([
    ['plain http', `http://api.vercel.com${HOOK_PATH}`],
    ['another host', `https://hooks.example.test${HOOK_PATH}`],
    ['a host that only starts with the right one', `https://api.vercel.com.example.test${HOOK_PATH}`],
    ['another port', `https://api.vercel.com:8443${HOOK_PATH}`],
    ['a user name', ['https://someone', `api.vercel.com${HOOK_PATH}`].join('@')],
    ['a user name and password', ['https://someone:made-up', `api.vercel.com${HOOK_PATH}`].join('@')],
    ['another path', 'https://api.vercel.com/v13/deployments'],
    ['the hook prefix alone', 'https://api.vercel.com/v1/integrations/deploy/'],
    ['a path that leaves the prefix', `https://api.vercel.com/v1/integrations/deploy/../../../v13/x`],
    ['a fragment', `${HOOK}#part`],
    ['an empty fragment', `${HOOK}#`],
    ['no scheme', `api.vercel.com${HOOK_PATH}`],
    ['not an address', 'made up words'],
  ])('sends nothing to an address with %s, and reports it once in fixed words', async (_shape, stored) => {
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = stored;
    const got = await run(mode);

    expect(got.scannerLibraryRefresh).toEqual({ ok: false, reason: 'address_unusable' });
    expect(fetchSpy).not.toHaveBeenCalled();
    const reports = stepReports();
    expect(reports).toHaveLength(1);
    const text = reportText(reports[0]!);
    expect(text).not.toContain(stored);
    expect(text).not.toContain('made_up_hook');
    expect(text).not.toContain('api.vercel.com');
    expect(got.text).not.toContain('made_up_hook');
    expectHostAnswerUnchanged(mode, got);
  });

  it.each([301, 400, 401, 404, 429, 500, 503])(
    'reports a %s answer as refused, with the status number only',
    async (status) => {
      h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
      const answer = hookAnswer(status);
      fetchSpy.mockResolvedValueOnce(answer);
      const got = await run(mode);

      expect(got.scannerLibraryRefresh).toEqual({ ok: false, reason: 'refused' });
      const reports = stepReports();
      expect(reports).toHaveLength(1);
      expect(reports[0]![1]).toEqual({
        tag: 'cron.scanner-library-refresh',
        level: 'warning',
        extra: { status },
      });
      expect(reportText(reports[0]!)).not.toContain('made_up_hook');
      expect(answer.json).not.toHaveBeenCalled();
      expect(answer.text).not.toHaveBeenCalled();
      expectHostAnswerUnchanged(mode, got);
    },
  );

  it('reports a failed request in its own words, never the error text that names the hook', async () => {
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
    fetchSpy.mockRejectedValueOnce(
      new TypeError(`fetch failed for ${HOOK}?buildCache=false`, {
        cause: new Error(`connect refused ${HOOK}`),
      }),
    );
    const got = await run(mode);

    expect(got.scannerLibraryRefresh).toEqual({ ok: false, reason: 'unreachable' });
    const reports = stepReports();
    expect(reports).toHaveLength(1);
    const text = reportText(reports[0]!);
    expect(text).not.toContain('made_up_hook');
    expect(text).not.toContain('api.vercel.com');
    expect(text).not.toContain('fetch failed');
    expect(got.text).not.toContain('made_up_hook');
    expectHostAnswerUnchanged(mode, got);
  });

  it('reports a fetch that throws before it starts the same way', async () => {
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
    fetchSpy.mockImplementationOnce(() => {
      throw new TypeError(`bad request to ${HOOK}`);
    });
    const got = await run(mode);
    expect(got.scannerLibraryRefresh).toEqual({ ok: false, reason: 'unreachable' });
    const reports = stepReports();
    expect(reports).toHaveLength(1);
    expect(reportText(reports[0]!)).not.toContain('made_up_hook');
    expectHostAnswerUnchanged(mode, got);
  });

  it('stops waiting at its time limit, aborts the request and answers timeout', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
    let signal: AbortSignal | undefined;
    fetchSpy.mockImplementationOnce(
      (_url: URL, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal = init.signal ?? undefined;
          signal?.addEventListener('abort', () =>
            reject(new DOMException(`aborted ${HOOK}`, 'AbortError')),
          );
        }),
    );
    setCert(mode);
    let settled = false;
    const pending = GET(req()).then((res) => {
      settled = true;
      return res;
    });

    await vi.advanceTimersByTimeAsync(SCANNER_REFRESH_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const res = await pending;
    expect(settled).toBe(true);
    expect(signal?.aborted).toBe(true);

    const text = await res.text();
    const { scannerLibraryRefresh, signInNetworkList: _list, ...hostBody } = JSON.parse(text) as Record<string, unknown>;
    expect(scannerLibraryRefresh).toEqual({ ok: false, reason: 'timeout' });
    const reports = stepReports();
    expect(reports).toHaveLength(1);
    expect(reportText(reports[0]!)).not.toContain('made_up_hook');
    expect(text).not.toContain('made_up_hook');
    expectHostAnswerUnchanged(mode, { res, hostBody });
  });

  it('answers timeout too when the request ignores the abort', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    h.env.SCANNER_LIBRARY_REFRESH_HOOK_URL = HOOK;
    fetchSpy.mockImplementationOnce(() => new Promise(() => {}));
    setCert(mode);
    const pending = GET(req());
    await vi.advanceTimersByTimeAsync(SCANNER_REFRESH_TIMEOUT_MS);
    const res = await pending;
    const { scannerLibraryRefresh, signInNetworkList: _list, ...hostBody } = (await res.json()) as Record<string, unknown>;
    expect(scannerLibraryRefresh).toEqual({ ok: false, reason: 'timeout' });
    expect(stepReports()).toHaveLength(1);
    expectHostAnswerUnchanged(mode, { res, hostBody });
  });
});
