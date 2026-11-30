import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type LocalServer, startLocalServer } from '@/test/local-http';

import {
  readScanAnswer,
  requestUploadScan,
  signScanRequest,
  UPLOAD_SCAN_ANSWER_MAX_BYTES,
  UPLOAD_SCAN_UNSCANNABLE_REASONS,
  uploadScannerSettings,
  type UploadScanAnswer,
  type UploadScannerSettings,
} from './upload-scan-client';

// ---------------------------------------------------------------------------
// The scanner's client (stage 6e-2). Every value is made up: the scanner's
// address is scanner.example.com, the storage link names storage.example.com,
// and the shared value is a dull run of letters and digits held under a
// neutral name (secret-shaped-fixtures.guard.test.ts).
// ---------------------------------------------------------------------------

const SHARED_VALUE = 'abcdefghijklmnopqrstuvwxyz0123456789';
const LINK = 'https://storage.example.com/storage/v1/object/sign/item-images/x.png?token=made-up';
const ON = { state: 'on', endpoint: 'https://scanner.example.com/scan', secret: SHARED_VALUE } as const;
/** 2025-11-30T00:00:00Z, the stamp of the vector below. */
const STAMP_MS = 1_764_460_800_000;

const DB = { main: 62, daily: 27463, bytecode: 339, date: '2026-11-29T08:51:00Z', age_days: 0.65 };
const ENGINE = 'ClamAV 1.4.6';

function jsonResponse(status: number, body: unknown, type = 'application/json'): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': type },
  });
}

function ask(fetchImpl: typeof fetch, extra: Partial<Parameters<typeof requestUploadScan>[0]> = {}) {
  return requestUploadScan({
    settings: ON,
    link: LINK,
    maxBytes: 1234,
    trustedSourceToken: null,
    timeoutMs: 40_000,
    fetchImpl,
    now: () => STAMP_MS,
    ...extra,
  });
}

const consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    consoleSpies.push(vi.spyOn(console, m).mockImplementation(() => undefined));
  }
});
afterEach(() => {
  // Nothing in the client logs: not the link, not the secret, not the header.
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  consoleSpies.length = 0;
  vi.useRealTimers();
});

describe('the settings', () => {
  const settings = (url?: string, secret?: string): UploadScannerSettings =>
    uploadScannerSettings({ UPLOAD_SCANNER_URL: url, UPLOAD_SCANNER_SECRET: secret });

  it('neither set is off; both set and usable is on, with the scan endpoint built from the origin', () => {
    expect(settings(undefined, undefined)).toEqual({ state: 'off' });
    expect(settings('', '  ')).toEqual({ state: 'off' });
    expect(settings('https://scanner.example.com', SHARED_VALUE)).toEqual(ON);
    expect(settings(' https://scanner.example.com/ ', SHARED_VALUE)).toEqual(ON);
    expect(settings('https://scanner.example.com:8443', SHARED_VALUE)).toEqual({
      ...ON,
      endpoint: 'https://scanner.example.com:8443/scan',
    });
  });

  it('one of the two, or an unusable value, is misconfigured (and never throws)', () => {
    const problem = (url?: string, secret?: string) => {
      const s = settings(url, secret);
      return s.state === 'misconfigured' ? s.problem : s.state;
    };
    expect(problem('https://scanner.example.com', '')).toBe('secret_missing');
    expect(problem('', SHARED_VALUE)).toBe('address_missing');
    expect(problem('http://scanner.example.com', SHARED_VALUE)).toBe('address_not_https');
    expect(problem('ftp://scanner.example.com', SHARED_VALUE)).toBe('address_not_https');
    expect(problem('scanner.example.com', SHARED_VALUE)).toBe('address_unusable');
    expect(problem('https://user:pw@scanner.example.com', SHARED_VALUE)).toBe('address_unusable');
    expect(problem('https://scanner.example.com/scan', SHARED_VALUE)).toBe('address_unusable');
    expect(problem('https://scanner.example.com/?x=1', SHARED_VALUE)).toBe('address_unusable');
    expect(problem('https://scanner.example.com/#x', SHARED_VALUE)).toBe('address_unusable');
    expect(problem('https://scanner.example.com', 'short')).toBe('secret_too_weak');
    expect(problem('https://scanner.example.com', 'a'.repeat(40))).toBe('secret_too_weak');
    expect(problem('https://scanner.example.com', `${SHARED_VALUE}é`)).toBe('secret_too_weak');
    expect(problem('https://scanner.example.com', `abc def${SHARED_VALUE}`)).toBe('secret_too_weak');
  });
});

describe('the signature (the scanner’s own rule)', () => {
  it('matches the vector made with the scanner’s own signer (apps/scanner app/scanlib.py sign)', () => {
    // python3 -c 'import scanlib as sl; print(sl.sign(b"abcdefghijklmnopqrstuvwxyz0123456789",
    //   b"{\"url\":\"<LINK>\",\"max_bytes\":1234}", 1764460800))'  (verify_signature: True at +60 s, False at +61 s)
    const body = `{"url":"${LINK}","max_bytes":1234}`;
    expect(signScanRequest(SHARED_VALUE, body, 1_764_460_800)).toBe(
      't=1764460800,v1=85a020ebccb025ea22d8fb8564d5bf1cabf7472c45e52210d84772ff027f2697',
    );
    // Whole seconds, as the scanner reads them.
    expect(signScanRequest(SHARED_VALUE, body, 1_764_460_800.9)).toBe(signScanRequest(SHARED_VALUE, body, 1_764_460_800));
    // The body and the stamp are both signed.
    expect(signScanRequest(SHARED_VALUE, body.replace('1234', '1235'), 1_764_460_800)).not.toContain('85a020eb');
    expect(signScanRequest(SHARED_VALUE, body, 1_764_460_801)).not.toContain('85a020eb');
  });

  it('sends exactly that body and header to the endpoint, by POST, with redirects not followed', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { verdict: 'clean', bytes: 10, ms: 3, engine: ENGINE, db: DB }));
    await ask(fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://scanner.example.com/scan');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    expect(init.body).toBe(`{"url":"${LINK}","max_bytes":1234}`);
    expect(init.headers).toEqual({
      'content-type': 'application/json',
      'x-scan-signature': 't=1764460800,v1=85a020ebccb025ea22d8fb8564d5bf1cabf7472c45e52210d84772ff027f2697',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('adds the platform token for Trusted Sources only when there is one', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { verdict: 'clean', bytes: 10, ms: 3, engine: ENGINE, db: DB }));
    await ask(fetchImpl as unknown as typeof fetch, { trustedSourceToken: 'made.up.token' });
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)['x-vercel-trusted-oidc-idp-token']).toBe('made.up.token');
  });
});

describe('every answer of the contract', () => {
  const at = (status: number, body: unknown) => ask(vi.fn(async () => jsonResponse(status, body)) as unknown as typeof fetch);

  it('clean, found and unscannable, with the engine and the library date', async () => {
    expect(await at(200, { verdict: 'clean', bytes: 10, ms: 3, engine: ENGINE, db: DB })).toEqual({
      verdict: 'clean',
      engine: ENGINE,
      libraryDate: DB.date,
    });
    expect(
      await at(200, { verdict: 'found', signature: 'Win.Test.EICAR_HDB-1', bytes: 68, ms: 5, engine: ENGINE, db: DB }),
    ).toEqual({ verdict: 'found', signature: 'Win.Test.EICAR_HDB-1', engine: ENGINE, libraryDate: DB.date });
    for (const reason of UPLOAD_SCAN_UNSCANNABLE_REASONS) {
      expect(await at(200, { verdict: 'unscannable', reason, bytes: 10, ms: 3, engine: ENGINE, db: DB })).toEqual({
        verdict: 'unscannable',
        reason,
        engine: ENGINE,
        libraryDate: DB.date,
      });
    }
    // The heuristic's name is read with engine_heuristic, and never kept.
    expect(
      await at(200, {
        verdict: 'unscannable',
        reason: 'engine_heuristic',
        heuristic: 'Heuristics.Phishing.Email.SpoofedDomain',
        bytes: 10,
        ms: 3,
        engine: ENGINE,
        db: DB,
      }),
    ).toEqual({ verdict: 'unscannable', reason: 'engine_heuristic', engine: ENGINE, libraryDate: DB.date });
  });

  it('error, with each status the contract gives it', async () => {
    for (const reason of ['fetch_failed', 'fetch_status', 'redirect', 'timeout', 'engine_error', 'url_refused']) {
      expect(await at(200, { verdict: 'error', reason, bytes: 0, ms: 3, engine: ENGINE, db: DB })).toEqual({
        verdict: 'error',
        reason,
        engine: ENGINE,
        libraryDate: DB.date,
      });
    }
    for (const reason of ['engine_not_ready', 'library_stale', 'busy']) {
      expect(await at(503, { verdict: 'error', reason, bytes: 0, ms: 0, engine: null, db: DB })).toEqual({
        verdict: 'error',
        reason,
        engine: null,
        libraryDate: DB.date,
      });
    }
    expect(await at(400, { verdict: 'error', reason: 'bad_request' })).toEqual({
      verdict: 'error',
      reason: 'bad_request',
      engine: null,
      libraryDate: null,
    });
  });
});

describe('anything else is error, never clean', () => {
  const clean = { verdict: 'clean', bytes: 10, ms: 3, engine: ENGINE, db: DB };
  const CASES: Array<[string, number, unknown, string?]> = [
    ['not JSON', 200, 'clean'],
    ['JSON, not an object', 200, '["clean"]'],
    ['null', 200, 'null'],
    ['an unknown key', 200, { ...clean, safe: true }],
    ['an unknown verdict', 200, { ...clean, verdict: 'ok' }],
    ['no verdict', 200, { bytes: 10, ms: 3, engine: ENGINE, db: DB }],
    ['found without a signature name', 200, { ...clean, verdict: 'found' }],
    ['found with an empty signature name', 200, { ...clean, verdict: 'found', signature: '' }],
    ['found with a signature name that is not one', 200, { ...clean, verdict: 'found', signature: 'a b<script>' }],
    ['found with a reason', 200, { ...clean, verdict: 'found', signature: 'Eicar-Signature', reason: 'macros' }],
    ['clean with a signature name', 200, { ...clean, signature: 'Eicar-Signature' }],
    ['clean with a reason', 200, { ...clean, reason: 'macros' }],
    ['unscannable without a reason', 200, { ...clean, verdict: 'unscannable' }],
    ['unscannable with an unknown reason', 200, { ...clean, verdict: 'unscannable', reason: 'looks_fine' }],
    ['a heuristic with another reason', 200, { ...clean, verdict: 'unscannable', reason: 'macros', heuristic: 'Heuristics.X' }],
    ['error with an unknown reason', 200, { verdict: 'error', reason: 'whatever' }],
    ['error without a reason', 200, { verdict: 'error' }],
    ['busy with 200', 200, { verdict: 'error', reason: 'busy' }],
    ['fetch_failed with 503', 503, { verdict: 'error', reason: 'fetch_failed' }],
    ['bad_request with 200', 200, { verdict: 'error', reason: 'bad_request' }],
    ['clean with 503', 503, clean],
    ['clean with 400', 400, clean],
    ['no engine', 200, { ...clean, engine: undefined }],
    ['a null engine on a verdict', 200, { ...clean, engine: null }],
    ['an engine that is not one', 200, { ...clean, engine: 'ClamAV <b>1</b>' }],
    ['no library', 200, { ...clean, db: undefined }],
    ['a null library on a verdict', 200, { ...clean, db: null }],
    ['a library with an unknown key', 200, { ...clean, db: { ...DB, extra: 1 } }],
    ['a library date that is not one', 200, { ...clean, db: { ...DB, date: 'yesterday' } }],
    ['a library version that is not a count', 200, { ...clean, db: { ...DB, daily: '27463' } }],
    ['a negative byte count', 200, { ...clean, bytes: -1 }],
    ['a fractional time', 200, { ...clean, ms: 1.5 }],
    ['the right body as text/plain', 200, clean, 'text/plain'],
    ['the right body as text/html', 200, clean, 'text/html'],
  ];
  for (const [name, status, body, type] of CASES) {
    it(name, async () => {
      const answer = await ask(vi.fn(async () => jsonResponse(status, body, type)) as unknown as typeof fetch);
      expect(answer).toEqual({ verdict: 'error', reason: 'bad_answer', engine: null, libraryDate: null });
    });
  }

  it('an answer longer than the cap, stated or not', async () => {
    const long = JSON.stringify({ ...clean, pad: 'x'.repeat(UPLOAD_SCAN_ANSWER_MAX_BYTES) });
    const stated = new Response(long, { status: 200, headers: { 'content-type': 'application/json' } });
    expect((await ask(vi.fn(async () => stated) as unknown as typeof fetch)).verdict).toBe('error');
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 20; i += 1) c.enqueue(new Uint8Array(1024).fill(0x20));
        c.close();
      },
    });
    const unstated = new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    expect(await ask(vi.fn(async () => unstated) as unknown as typeof fetch)).toEqual({
      verdict: 'error',
      reason: 'bad_answer',
      engine: null,
      libraryDate: null,
    });
  });

  it('bytes that are not UTF-8', async () => {
    const res = new Response(new Uint8Array([0x7b, 0xff, 0x7d]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    expect(await ask(vi.fn(async () => res) as unknown as typeof fetch)).toEqual({
      verdict: 'error',
      reason: 'bad_answer',
      engine: null,
      libraryDate: null,
    });
  });

  it('a redirect, a refusal and any other status, by status alone', async () => {
    const reasonFor = async (status: number) =>
      ((await ask(vi.fn(async () => new Response(null, { status, headers: { location: 'https://elsewhere.example.com/' } })) as unknown as typeof fetch)) as Extract<UploadScanAnswer, { verdict: 'error' }>).reason;
    for (const s of [301, 302, 303, 307, 308]) expect(await reasonFor(s)).toBe('scanner_redirect');
    for (const s of [401, 403, 404]) expect(await reasonFor(s)).toBe('scanner_refused');
    for (const s of [201, 204, 500, 502, 504]) expect(await reasonFor(s)).toBe('scanner_status');
  });

  it('a network failure', async () => {
    const answer = await ask(vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch);
    expect(answer).toEqual({ verdict: 'error', reason: 'unreachable', engine: null, libraryDate: null });
  });

  it('readScanAnswer itself refuses what is not an object', () => {
    expect(readScanAnswer(200, undefined)).toBeNull();
    expect(readScanAnswer(200, 'clean')).toBeNull();
    expect(readScanAnswer(200, [clean])).toBeNull();
  });
});

describe('the deadline (fake timers: nothing here waits on the wall clock)', () => {
  it('no answer at all: error / no_answer at the deadline, and the request is aborted', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init.signal as AbortSignal;
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const pending = ask(fetchImpl as unknown as typeof fetch, { timeoutMs: 40_000 });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(39_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ verdict: 'error', reason: 'no_answer', engine: null, libraryDate: null });
    expect(signal?.aborted).toBe(true);
  });

  it('headers in time but a body that never ends: error / no_answer at the deadline', async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"verdict":"cl'));
          (init.signal as AbortSignal).addEventListener('abort', () => {
            cancelled = true;
            c.error(new DOMException('aborted', 'AbortError'));
          });
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const pending = ask(fetchImpl as unknown as typeof fetch, { timeoutMs: 40_000 });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await pending).toEqual({ verdict: 'error', reason: 'no_answer', engine: null, libraryDate: null });
    expect(cancelled).toBe(true);
  });

  it('an answer before the deadline is the answer, and the timer is cleared', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => jsonResponse(200, { verdict: 'clean', bytes: 1, ms: 1, engine: ENGINE, db: DB }));
    const answer = await ask(fetchImpl as unknown as typeof fetch, { timeoutMs: 40_000 });
    expect(answer.verdict).toBe('clean');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a redirect is never followed (a real socket, made-up servers)', () => {
  let target: LocalServer;
  let redirector: LocalServer;
  const hits: string[] = [];

  beforeEach(async () => {
    hits.length = 0;
    target = await startLocalServer((req, res) => {
      hits.push(`target ${req.method}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ verdict: 'clean', bytes: 1, ms: 1, engine: ENGINE, db: DB }));
    });
    redirector = await startLocalServer((req, res) => {
      hits.push(`redirector ${req.method}`);
      res.writeHead(307, { location: `${target.origin}/scan` });
      res.end();
    });
  });
  afterEach(async () => {
    await target.close();
    await redirector.close();
  });

  it('a 307 from the scanner’s address is error / scanner_redirect, and the other server is never asked', async () => {
    const answer = await requestUploadScan({
      // The settings function would refuse http; the request is built by hand to reach a loopback server.
      settings: { state: 'on', endpoint: `${redirector.origin}/scan`, secret: SHARED_VALUE },
      link: LINK,
      maxBytes: 1234,
      trustedSourceToken: null,
      timeoutMs: 10_000,
    });
    expect(answer).toEqual({ verdict: 'error', reason: 'scanner_redirect', engine: null, libraryDate: null });
    expect(hits).toEqual(['redirector POST']);
  });
});
