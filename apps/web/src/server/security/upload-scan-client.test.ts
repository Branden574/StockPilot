import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type LocalServer, startLocalServer } from '@/test/local-http';

import {
  readScanAnswer,
  recordableEngine,
  recordableSignature,
  requestUploadScan,
  sendsPlatformToken,
  signScanRequest,
  UPLOAD_SCAN_ANSWER_MAX_BYTES,
  UPLOAD_SCAN_UNNAMED_SIGNATURE,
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
/** The record's own signature and engine forms (migration 0488), word for word. */
const RECORD_SIGNATURE = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$/;
const RECORD_ENGINE = /^ClamAV [0-9]{1,4}(\.[0-9]{1,6}){1,3}([.-][0-9A-Za-z]{1,16})?$/;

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

  it('a host that is not a public name is refused: treated as not configured, whatever the secret', () => {
    for (const address of [
      'https://10.0.0.1',
      'https://127.0.0.1',
      'https://169.254.169.254',
      'https://0x7f000001',
      'https://2130706433',
      'https://[::1]',
      'https://[fe80::1]',
      'https://[::ffff:127.0.0.1]',
      'https://localhost',
      'https://LOCALHOST:8443',
      'https://scanner.localhost',
      'https://scanner',
      'https://metadata.google.internal',
      'https://scanner.internal',
      'https://scanner.local',
      'https://scanner.example.com.',
    ]) {
      expect(settings(address, SHARED_VALUE), address).toEqual({ state: 'off', refused: 'address_host_not_public' });
      expect(settings(address, 'short'), address).toEqual({ state: 'off', refused: 'address_host_not_public' });
    }
    // Public names stay on, a platform host among them.
    expect(settings('https://scanner.example.com', SHARED_VALUE)).toEqual(ON);
    expect(settings('https://made-up-scanner.vercel.app', SHARED_VALUE)).toEqual({
      ...ON,
      endpoint: 'https://made-up-scanner.vercel.app/scan',
    });
    expect(settings('https://internal.example.com', SHARED_VALUE).state).toBe('on');
    // The checks before it still answer first: http is not https, a path is not an origin.
    expect(settings('http://127.0.0.1', SHARED_VALUE)).toEqual({ state: 'misconfigured', problem: 'address_not_https' });
    expect(settings('https://localhost/scan', SHARED_VALUE)).toEqual({
      state: 'misconfigured',
      problem: 'address_unusable',
    });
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

  it('adds the platform token for Trusted Sources only to a host under .vercel.app, and only when there is one', async () => {
    const sentTo = async (endpoint: string, token: string | null) => {
      const fetchImpl = vi.fn(async () => jsonResponse(200, { verdict: 'clean', bytes: 10, ms: 3, engine: ENGINE, db: DB }));
      await ask(fetchImpl as unknown as typeof fetch, { settings: { ...ON, endpoint }, trustedSourceToken: token });
      const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe(endpoint);
      return init.headers as Record<string, string>;
    };
    const platform = await sentTo('https://made-up-scanner.vercel.app/scan', 'made.up.token');
    expect(platform['x-vercel-trusted-oidc-idp-token']).toBe('made.up.token');
    expect(platform['x-scan-signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    // Any other allowed host: the signed request, never the token.
    for (const other of [
      'https://scanner.example.com/scan',
      'https://vercel.app.example.com/scan',
      'https://madeupvercel.app/scan',
    ]) {
      const headers = await sentTo(other, 'made.up.token');
      expect(headers['x-vercel-trusted-oidc-idp-token'], other).toBeUndefined();
      expect(headers['x-scan-signature'], other).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    }
    expect((await sentTo('https://made-up-scanner.vercel.app/scan', null))['x-vercel-trusted-oidc-idp-token']).toBeUndefined();
    expect(sendsPlatformToken('not an address')).toBe(false);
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
    ['found with a signature that is not a string', 200, { ...clean, verdict: 'found', signature: 42 }],
    ['found with an empty signature name', 200, { ...clean, verdict: 'found', signature: '' }],
    ['found with a whitespace-only signature name', 200, { ...clean, verdict: 'found', signature: ' \t\n ' }],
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
    ['an engine that is not a string', 200, { ...clean, engine: 146 }],
    ['a clean whose engine is not in the record’s form', 200, { ...clean, engine: 'ClamAV <b>1</b>' }],
    ['a clean whose engine is wider than the record’s', 200, { ...clean, engine: 'ClamAV 1.4.6+made.up' }],
    ['an unscannable whose engine is not in the record’s form', 200, { ...clean, verdict: 'unscannable', reason: 'macros', engine: 'Made Up Engine 2.0' }],
    ['an unscannable whose engine is wider than the record’s', 200, { ...clean, verdict: 'unscannable', reason: 'macros', engine: 'ClamAV 1.4.6/27833' }],
    ['an error whose engine is not a string', 200, { verdict: 'error', reason: 'timeout', engine: ['ClamAV 1.4.6'] }],
    ['a heuristic name that is not a string', 200, { ...clean, verdict: 'unscannable', reason: 'engine_heuristic', heuristic: 7 }],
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

  /** A valid clean answer padded with spaces (JSON allows them) to `length` bytes, in 1 KiB chunks, counting reads. */
  function padded(length: number, stated: boolean) {
    const bytes = new Uint8Array(length).fill(0x20);
    bytes.set(new TextEncoder().encode(JSON.stringify(clean)));
    let offset = 0;
    const reads = { count: 0 };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          reads.count += 1;
          if (offset >= bytes.byteLength) {
            c.close();
            return;
          }
          c.enqueue(bytes.slice(offset, offset + 1024));
          offset += 1024;
        },
      },
      { highWaterMark: 0 },
    );
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (stated) headers['content-length'] = String(length);
    return { response: new Response(body, { status: 200, headers }), reads };
  }
  const BAD = { verdict: 'error', reason: 'bad_answer', engine: null, libraryDate: null };
  const CLEAN = { verdict: 'clean', engine: ENGINE, libraryDate: DB.date };

  it('a VALID answer whose stated length is past the cap is refused before a byte of it is read', async () => {
    const control = padded(UPLOAD_SCAN_ANSWER_MAX_BYTES, true);
    expect(await ask(vi.fn(async () => control.response) as unknown as typeof fetch)).toEqual(CLEAN);
    const over = padded(UPLOAD_SCAN_ANSWER_MAX_BYTES + 1, true);
    expect(await ask(vi.fn(async () => over.response) as unknown as typeof fetch)).toEqual(BAD);
    // The stated length alone refused it: the streamed cap never had to read.
    expect(over.reads.count).toBe(0);
  });

  it('a VALID answer padded past the cap with no stated length is refused by the streamed cap', async () => {
    const control = padded(UPLOAD_SCAN_ANSWER_MAX_BYTES, false);
    expect(await ask(vi.fn(async () => control.response) as unknown as typeof fetch)).toEqual(CLEAN);
    const over = padded(UPLOAD_SCAN_ANSWER_MAX_BYTES + 1, false);
    expect(await ask(vi.fn(async () => over.response) as unknown as typeof fetch)).toEqual(BAD);
    // It read up to the cap and stopped: never the whole of a longer answer.
    expect(over.reads.count).toBeLessThanOrEqual(Math.ceil(UPLOAD_SCAN_ANSWER_MAX_BYTES / 1024) + 2);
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

describe('a found’s names are fitted to the record; a found with a name stays found', () => {
  const at = (body: unknown) => ask(vi.fn(async () => jsonResponse(200, body)) as unknown as typeof fetch);
  const found = (signature: unknown) => ({ verdict: 'found', signature, bytes: 68, ms: 5, engine: ENGINE, db: DB });

  it.each([
    ['a slash', 'Win.Trojan/Agent-1', 'Win.Trojan_Agent-1'],
    ['an exclamation mark', 'Doc.Macro.Agent!x-2', 'Doc.Macro.Agent_x-2'],
    ['a leading brace', '{HEX}Win.Test.Made-Up', 'HEX_Win.Test.Made-Up'],
    ['spaces', 'Made Up Test Signature', 'Made_Up_Test_Signature'],
    ['a leading underscore', '_Made.Up', 'Made.Up'],
    ['markup', 'a b<script>', 'a_b_script_'],
    ['300 characters', 'A'.repeat(300), 'A'.repeat(128)],
    ['300 characters with a slash every other', 'x/'.repeat(150), 'x_'.repeat(64)],
    ['nothing the record keeps', '{}!/', UPLOAD_SCAN_UNNAMED_SIGNATURE],
    ['only exclamation marks', '!!!', UPLOAD_SCAN_UNNAMED_SIGNATURE],
  ])('found with %s: found, its name made to fit the record', async (_what, name, fitted) => {
    const answer = await at(found(name));
    expect(answer).toEqual({ verdict: 'found', signature: fitted, engine: ENGINE, libraryDate: DB.date });
    expect(fitted).toMatch(RECORD_SIGNATURE);
    expect(recordableSignature(name)).toBe(fitted);
  });

  it('a name the record already keeps is kept as it is', () => {
    for (const name of ['Win.Test.EICAR_HDB-1', 'Eicar-Signature', 'A', 'x'.repeat(128), 'Made:Up+1.2']) {
      expect(recordableSignature(name)).toBe(name);
    }
  });

  it('a found’s engine name wider than the record’s: its start in the record’s form, or none; the found stands', async () => {
    expect(recordableEngine('ClamAV 1.4.6')).toBe('ClamAV 1.4.6');
    expect(recordableEngine('ClamAV 1.4.6+made.up')).toBe('ClamAV 1.4.6');
    expect(recordableEngine('ClamAV 1.4.6/27833/Mon Nov 30 08:51:00 2026')).toBe('ClamAV 1.4.6');
    expect(recordableEngine('ClamAV 1.5.0-rc')).toBe('ClamAV 1.5.0-rc');
    for (const other of ['ClamAV <b>1</b>', 'Made Up Engine 2.0', '', 'x'.repeat(2000), ' ClamAV 1.4.6']) {
      expect(recordableEngine(other), other).toBeNull();
    }
    for (const name of ['ClamAV 1.4.6+made.up', 'ClamAV 1.4.6/27833/Mon']) {
      const fitted = recordableEngine(name)!;
      expect(fitted).toMatch(RECORD_ENGINE);
    }
    expect(await at({ ...found('Win.Trojan/Agent-1'), engine: 'ClamAV 1.4.6+made.up' })).toEqual({
      verdict: 'found',
      signature: 'Win.Trojan_Agent-1',
      engine: 'ClamAV 1.4.6',
      libraryDate: DB.date,
    });
    expect(await at({ ...found('Win.Trojan/Agent-1'), engine: 'Made Up Engine 2.0' })).toEqual({
      verdict: 'found',
      signature: 'Win.Trojan_Agent-1',
      engine: null,
      libraryDate: DB.date,
    });
    expect(await at({ verdict: 'error', reason: 'timeout', engine: 'Made Up Engine 2.0', db: DB })).toEqual({
      verdict: 'error',
      reason: 'timeout',
      engine: null,
      libraryDate: DB.date,
    });
  });

  it('a heuristic’s name with characters the record does not keep is still unscannable (it is never kept)', async () => {
    for (const heuristic of ['Heuristics.Made/Up', 'Heuristics.Made!Up', '{Heuristics}']) {
      expect(
        await at({ verdict: 'unscannable', reason: 'engine_heuristic', heuristic, bytes: 10, ms: 3, engine: ENGINE, db: DB }),
      ).toEqual({ verdict: 'unscannable', reason: 'engine_heuristic', engine: ENGINE, libraryDate: DB.date });
    }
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
      // The settings function would refuse http and a loopback host; the request is built by hand to reach one.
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
