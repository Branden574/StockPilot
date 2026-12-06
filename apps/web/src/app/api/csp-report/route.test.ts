// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /api/csp-report (docket B17, step 1): where browsers send what the
 * report-only policy would have blocked. Pinned here: it drops oversized,
 * malformed and foreign bodies without asking the limiter, and reads a real
 * browser batch; it keeps only the directive, the blocked host, a capped
 * route pattern and a count (never a query string, an id, a token, a sample
 * or the policy's nonce); it logs a kind once per 15 minutes per instance
 * with the count since, at most 2 lines a post; it asks the rate limiter at
 * most once a post, only when a line is due, at most 60 times a minute per
 * instance (refused and failed calls count), never for a minute after a
 * failure nor for an address it refused; a refused or skipped line leaves the
 * kind due for other senders; a flood of new kinds does not wipe the counts
 * of others; and every answer is the same empty 204.
 */

type Answer = { allowed: boolean; count: number; resetAt: number; failed?: true };
const checkRateLimit = vi.fn(
  async (..._a: unknown[]): Promise<Answer> => ({ allowed: true, count: 1, resetAt: Date.now() + 1000 }),
);
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
}));
// The sender's address, from a test header (several senders in one test).
vi.mock('@/lib/client-ip', () => ({
  clientIpFromRequest: (req: Request) => req.headers.get('x-test-ip') ?? '203.0.113.7',
}));

import {
  __resetCspReportTallyForTests,
  CSP_REPORT_BODY_LIMIT,
  FAILED_COOL_OFF_MS,
  LIMITER_CALLS_PER_MINUTE,
  LINES_PER_POST,
  ROUTE_LENGTH,
  ROUTE_SEGMENTS,
} from '@/lib/security/csp-report';

import { POST } from './route';

const ORIGIN = 'https://stockpilotusa.com';
const ITEM = '3f2c9a8e-1b2c-4d5e-8f90-123456789abc';
const NONCE_POLICY = "script-src 'self' 'nonce-c2VjcmV0bm9uY2V2YWx1ZQ' 'strict-dynamic'; report-uri /api/csp-report";

/** A report-uri report (Firefox, Safari) for an inline script on an item page with a search. */
function reportUriBody(overrides: Record<string, unknown> = {}) {
  return {
    'csp-report': {
      'document-uri': `${ORIGIN}/dashboard/inventory/${ITEM}?q=acme%20secret&tab=history#frag`,
      referrer: `${ORIGIN}/dashboard/inventory?q=private`,
      'violated-directive': 'script-src-elem',
      'effective-directive': 'script-src-elem',
      'original-policy': NONCE_POLICY,
      disposition: 'report',
      'blocked-uri': 'inline',
      'line-number': 12,
      'source-file': `${ORIGIN}/dashboard/inventory/${ITEM}?q=acme%20secret`,
      'script-sample': 'window.secretValue = "member@example.com"',
      'status-code': 200,
      ...overrides,
    },
  };
}

/** A Reporting API batch entry (Chrome, Edge). */
function reportToEntry(body: Record<string, unknown>) {
  return {
    type: 'csp-violation',
    age: 10,
    url: `${ORIGIN}/dashboard/orders/${ITEM}?token=abc`,
    user_agent: 'Mozilla/5.0',
    body: {
      documentURL: `${ORIGIN}/dashboard/orders/${ITEM}?token=abc`,
      effectiveDirective: 'script-src-elem',
      blockedURL: 'https://evil.example.net:8443/x.js?session=abc',
      originalPolicy: NONCE_POLICY,
      disposition: 'report',
      sample: '',
      sourceFile: `${ORIGIN}/_next/static/chunks/a.js`,
      lineNumber: 1,
      statusCode: 200,
      ...body,
    },
  };
}

function post(body: string, contentType = 'application/csp-report', headers: Record<string, string> = {}) {
  // The address rides in a test header (see the client-ip mock).
  return new Request(`${ORIGIN}/api/csp-report`, {
    method: 'POST',
    headers: { 'content-type': contentType, ...headers },
    body,
  });
}

let info: ReturnType<typeof vi.spyOn>;

/** Every line logged under the tag, parsed. */
function lines(): Array<Record<string, unknown>> {
  return info.mock.calls
    .filter((c: unknown[]) => c[0] === '[csp-report]')
    .map((c: unknown[]) => JSON.parse(c[1] as string) as Record<string, unknown>);
}

/** Everything that reached the console, as one string. */
function everythingLogged(): string {
  return JSON.stringify(info.mock.calls);
}

async function expectEmpty204(res: Response) {
  expect(res.status).toBe(204);
  expect(await res.text()).toBe('');
  expect(res.headers.get('cache-control')).toBe('no-store');
}

beforeEach(() => {
  __resetCspReportTallyForTests();
  checkRateLimit.mockClear();
  checkRateLimit.mockImplementation(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 1000 }));
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));
});

afterEach(() => {
  info.mockRestore();
  vi.useRealTimers();
});

describe('what is kept of a report', () => {
  it('a report-uri report: directive, route pattern, keyword, count; nothing of the query, the id, the sample or the nonce', async () => {
    await expectEmpty204(await POST(post(JSON.stringify(reportUriBody()))));
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 1 },
    ]);
    const all = everythingLogged();
    for (const leak of [ITEM, 'acme', 'secret', 'tab=', 'frag', 'member@example.com', 'c2VjcmV0bm9uY2V2YWx1ZQ', 'private']) {
      expect(all, leak).not.toContain(leak);
    }
    expect(checkRateLimit).toHaveBeenCalledWith('csp-report:ip:203.0.113.7', 30, 600_000, 'closed');
  });

  it('a Reporting API batch: the blocked host and port only, identical reports counted on one line', async () => {
    const body = JSON.stringify([
      reportToEntry({}),
      reportToEntry({}),
      reportToEntry({}),
      reportToEntry({ blockedURL: 'eval', effectiveDirective: 'script-src' }),
      // Not a CSP report: skipped.
      { type: 'deprecation', url: `${ORIGIN}/dashboard`, body: { id: 'x' } },
    ]);
    await expectEmpty204(await POST(post(body, 'application/reports+json')));
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'evil.example.net:8443', route: '/dashboard/orders/[id]', count: 3 },
      { directive: 'script-src', blocked: 'eval', route: '/dashboard/orders/[id]', count: 1 },
    ]);
    const all = everythingLogged();
    for (const leak of [ITEM, 'token=', 'session=', '/x.js', 'abc', 'c2VjcmV0bm9uY2V2YWx1ZQ']) {
      expect(all, leak).not.toContain(leak);
    }
    // One limiter call for the post, not one per line.
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
  });

  it("an extension's address keeps its scheme, not the extension; a blob page answers blob:", async () => {
    await POST(
      post(
        JSON.stringify(
          reportUriBody({
            'blocked-uri': 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/inject.js',
            'document-uri': `blob:${ORIGIN}/${ITEM}`,
          }),
        ),
      ),
    );
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'chrome-extension', route: 'blob:', count: 1 },
    ]);
    expect(everythingLogged()).not.toContain('abcdefghijklmnop');
  });

  it('a directive or address of the wrong shape is "unknown", and a long old-style violated-directive is cut to its name', async () => {
    await POST(
      post(
        JSON.stringify(
          reportUriBody({
            'effective-directive': undefined,
            'violated-directive': "script-src 'self' 'nonce-c2VjcmV0bm9uY2V2YWx1ZQ'",
            'blocked-uri': 'not a url at all',
          }),
        ),
      ),
    );
    await POST(
      post(JSON.stringify(reportUriBody({ 'effective-directive': 'script_src<x>', 'blocked-uri': 42, 'document-uri': 'javascript:alert(1)' }))),
    );
    expect(lines()).toEqual([
      { directive: 'script-src', blocked: 'unknown', route: '/dashboard/inventory/[id]', count: 1 },
      { directive: 'unknown', blocked: 'unknown', route: '/[unknown]', count: 1 },
    ]);
    expect(everythingLogged()).not.toContain('c2VjcmV0bm9uY2V2YWx1ZQ');
  });
});

describe('B17 step 2: a block of one of our own files names its path class, never the file', () => {
  it('a same-origin script names /_next/static, /ingest or other; each class is its own kind', async () => {
    const body = JSON.stringify([
      reportToEntry({ blockedURL: `${ORIGIN}/_next/static/chunks/app/layout-0a1b2c3d4e5f.js?dpl=dpl_secretbuild` }),
      reportToEntry({ blockedURL: `${ORIGIN}/_next/static/chunks/9f8e7d6c.js` }),
      reportToEntry({ blockedURL: `${ORIGIN}/ingest/static/recorder.js?v=1.2.3&token=abc` }),
      reportToEntry({ blockedURL: `${ORIGIN}/dashboard/inventory/${ITEM}/script.js?q=acme` }),
    ]);
    await POST(post(body, 'application/reports+json'));
    // Two lines a post: the other kind waits for a later post (point 1).
    await POST(post(JSON.stringify([reportToEntry({ blockedURL: `${ORIGIN}/assets/x.js` })]), 'application/reports+json'));
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'stockpilotusa.com', path: '/_next/static', route: '/dashboard/orders/[id]', count: 2 },
      { directive: 'script-src-elem', blocked: 'stockpilotusa.com', path: '/ingest', route: '/dashboard/orders/[id]', count: 1 },
      { directive: 'script-src-elem', blocked: 'stockpilotusa.com', path: 'other', route: '/dashboard/orders/[id]', count: 2 },
    ]);
    const all = everythingLogged();
    for (const leak of [ITEM, 'layout-0a1b2c3d4e5f', '9f8e7d6c', 'recorder', 'dpl_secretbuild', 'token=', 'acme', 'script.js', 'x.js', '/assets']) {
      expect(all, leak).not.toContain(leak);
    }
  });

  it('a report-uri report of a same-origin file reads the same way', async () => {
    await POST(
      post(
        kindBodyOf(`${ORIGIN}/_next/static/chunks/webpack-1234abcd.js`, {
          'document-uri': `${ORIGIN}/dashboard/picking`,
        }),
      ),
    );
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'stockpilotusa.com', path: '/_next/static', route: '/dashboard/picking', count: 1 },
    ]);
    expect(everythingLogged()).not.toContain('webpack-1234abcd');
  });

  it('another host, a keyword or a scheme names no path class', async () => {
    const body = JSON.stringify([
      reportToEntry({ blockedURL: 'https://cdn.example.net/_next/static/chunks/a.js' }),
      reportToEntry({ blockedURL: 'https://stockpilotusa.com.evil.example/_next/static/a.js' }),
      reportToEntry({ blockedURL: 'inline' }),
      reportToEntry({ blockedURL: 'blob:https://stockpilotusa.com/3f2c9a8e' }),
    ]);
    await POST(post(body, 'application/reports+json'));
    await POST(post(body, 'application/reports+json'));
    for (const line of lines()) expect(line).not.toHaveProperty('path');
    expect(lines().map((l) => l.blocked)).toEqual([
      'cdn.example.net',
      'stockpilotusa.com.evil.example',
      'inline',
      'blob',
    ]);
  });

  it('the same host on another port is not our origin', async () => {
    await POST(
      post(JSON.stringify([reportToEntry({ blockedURL: 'https://stockpilotusa.com:8443/_next/static/a.js' })]), 'application/reports+json'),
    );
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'stockpilotusa.com:8443', route: '/dashboard/orders/[id]', count: 1 },
    ]);
  });
});

/** A report-uri report body blocking `blocked`, with other fields overridden, as text. */
function kindBodyOf(blocked: string, overrides: Record<string, unknown> = {}) {
  return JSON.stringify(reportUriBody({ 'blocked-uri': blocked, ...overrides }));
}

/** A report-uri report body from `blocked` (a URL or keyword), as text. */
function kindBody(blocked: string, overrides: Record<string, unknown> = {}) {
  return JSON.stringify(reportUriBody({ 'blocked-uri': blocked, ...overrides }));
}

/** A post of `body` from `ip`. */
function from(ip: string, body: string, type = 'application/csp-report') {
  return post(body, type, { 'x-test-ip': ip });
}

const allow = async (): Promise<Answer> => ({ allowed: true, count: 1, resetAt: Date.now() + 600_000 });
const refuse = async (): Promise<Answer> => ({ allowed: false, count: 31, resetAt: Date.now() + 600_000 });
const fail = async (): Promise<Answer> => ({ allowed: false, count: 30, resetAt: Date.now() + 600_000, failed: true });

describe('what is dropped, unread by the limiter and the log', () => {
  it('a body over the limit by its declared length', async () => {
    const res = await POST(
      post(JSON.stringify(reportUriBody()), 'application/csp-report', {
        'content-length': String(CSP_REPORT_BODY_LIMIT + 1),
      }),
    );
    await expectEmpty204(res);
    expect(lines()).toEqual([]);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it('a body over the limit with no declared length (streamed, padded JSON)', async () => {
    const big = reportUriBody({ 'script-sample': 'x'.repeat(CSP_REPORT_BODY_LIMIT) });
    const req = new Request(`${ORIGIN}/api/csp-report`, {
      method: 'POST',
      headers: { 'content-type': 'application/csp-report' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify(big)));
          controller.close();
        },
      }),
      // @ts-expect-error -- Node's fetch needs this for a stream body.
      duplex: 'half',
    });
    expect(req.headers.get('content-length')).toBeNull();
    await expectEmpty204(await POST(req));
    expect(lines()).toEqual([]);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', '{"csp-report": {', 'application/csp-report'],
    ['JSON of another shape', '{"hello": "world"}', 'application/csp-report'],
    ['an empty batch', '[]', 'application/reports+json'],
    ['a batch of no CSP reports', '[{"type":"intervention","body":{}}]', 'application/reports+json'],
    ['a csp-report that is not an object', '{"csp-report": "inline"}', 'application/csp-report'],
    ['a report under a content type no browser sends', JSON.stringify(reportUriBody()), 'text/plain'],
    ['a form post', 'csp-report=1', 'application/x-www-form-urlencoded'],
  ])('%s', async (_label, body, type) => {
    await expectEmpty204(await POST(post(body, type)));
    expect(lines()).toEqual([]);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });
});

describe('point 3: a real browser batch fits', () => {
  it("reads a Reporting API batch of 20 reports, each with the full policy text (some 30 KB)", async () => {
    // The candidate policy as sent in production is about 1.2 KB; every report repeats it.
    const policy = `${NONCE_POLICY}; ${'img-src https://example.org '.repeat(40)}`;
    expect(policy.length).toBeGreaterThan(1200);
    const batch = Array.from({ length: 20 }, () => reportToEntry({ originalPolicy: policy }));
    const text = JSON.stringify(batch);
    expect(text.length).toBeGreaterThan(16 * 1024);
    expect(text.length).toBeLessThan(CSP_REPORT_BODY_LIMIT);
    await expectEmpty204(await POST(post(text, 'application/reports+json')));
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'evil.example.net:8443', route: '/dashboard/orders/[id]', count: 20 },
    ]);
  });

  it('reads at most the first 20 reports of a longer batch', async () => {
    const batch = Array.from({ length: 40 }, (_, i) => ({
      type: 'csp-violation',
      body: { effectiveDirective: 'script-src-elem', blockedURL: `https://h${i}.example.com/a.js`, documentURL: `${ORIGIN}/dashboard` },
    }));
    const text = JSON.stringify(batch);
    // Each post logs at most 2 due kinds; twelve posts drain every kind it read.
    for (let i = 0; i < 12; i++) await POST(post(text, 'application/reports+json'));
    const got = lines().map((l) => l.blocked);
    expect(got).toEqual(Array.from({ length: 20 }, (_, i) => `h${i}.example.com`));
  });
});

describe('point 4: the logged route is capped', () => {
  it(`keeps at most ${ROUTE_SEGMENTS} segments and ${ROUTE_LENGTH} characters, marking the cut`, async () => {
    const deep = Array.from({ length: 30 }, (_, i) => `section-${'abcdefghij'.slice(0, (i % 10) + 1)}`).join('/');
    await POST(post(kindBody('inline', { 'document-uri': `${ORIGIN}/dashboard/${deep}?q=1` })));
    const [line] = lines();
    const route = String(line!.route);
    expect(route.length).toBeLessThanOrEqual(ROUTE_LENGTH);
    expect(route.endsWith('/[more]')).toBe(true);
    expect(route.split('/').filter(Boolean).length).toBeLessThanOrEqual(ROUTE_SEGMENTS + 1);
    expect(route.startsWith('/dashboard/section-a/section-ab/')).toBe(true);
  });

  it('cuts on characters too, when the segments are long', async () => {
    const long = Array.from({ length: 8 }, () => 'a'.repeat(39)).join('/');
    await POST(post(kindBody('inline', { 'document-uri': `${ORIGIN}/${long}` })));
    const route = String(lines()[0]!.route);
    expect(route.length).toBeLessThanOrEqual(ROUTE_LENGTH);
    expect(route.endsWith('/[more]')).toBe(true);
  });

  it('leaves a short route as it is', async () => {
    await POST(post(kindBody('inline')));
    expect(lines()[0]!.route).toBe('/dashboard/inventory/[id]');
  });
});

describe('point 1: at most 2 lines a post', () => {
  it('a post of 20 new kinds logs 2 lines and asks the limiter once; the rest stay due for later posts', async () => {
    const batch = JSON.stringify(
      Array.from({ length: 20 }, (_, i) => reportToEntry({ blockedURL: `https://k${i}.example.com/a.js` })),
    );
    await POST(post(batch, 'application/reports+json'));
    expect(lines()).toHaveLength(LINES_PER_POST);
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    await POST(post(batch, 'application/reports+json'));
    expect(lines().map((l) => l.blocked)).toEqual([
      'k0.example.com',
      'k1.example.com',
      'k2.example.com',
      'k3.example.com',
    ]);
    // A kind waiting its turn kept every report: k2 was counted twice.
    expect(lines()[2]!.count).toBe(2);
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
  });

  it('one address writes at most 2 lines per limiter-checked post: its 30 allowed posts give at most 60 lines', async () => {
    let calls = 0;
    checkRateLimit.mockImplementation(async () => {
      calls += 1;
      return { allowed: calls <= 30, count: calls, resetAt: Date.now() + 600_000 };
    });
    for (let i = 0; i < 40; i++) {
      const batch = JSON.stringify(
        Array.from({ length: 5 }, (_, j) => reportToEntry({ blockedURL: `https://p${i}-${j}.example.com/a.js` })),
      );
      await POST(from('198.51.100.1', batch, 'application/reports+json'));
    }
    expect(lines()).toHaveLength(60);
    // The 31st call was refused; the address is not asked about again in its window.
    expect(calls).toBe(31);
  });
});

describe('point 2: limiter calls are bounded per instance, with no database call when they say no', () => {
  it('a refused address is not asked about again until its window ends, however many new kinds it sends', async () => {
    checkRateLimit.mockImplementation(refuse);
    for (let i = 0; i < 25; i++) await POST(from('198.51.100.9', kindBody(`https://r${i}.example.com/a.js`)));
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(lines()).toEqual([]);

    // Another address is still asked, and logs.
    checkRateLimit.mockImplementation(allow);
    await POST(from('198.51.100.10', kindBody('https://other.example.com/a.js')));
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
    expect(lines()).toHaveLength(1);

    // After the refused address's window, it is asked again.
    vi.setSystemTime(new Date('2026-12-03T12:10:01Z'));
    await POST(from('198.51.100.9', kindBody('https://later.example.com/a.js')));
    expect(checkRateLimit).toHaveBeenCalledTimes(3);
  });

  it(`counts every call, refused ones too: at most ${LIMITER_CALLS_PER_MINUTE} a minute from one instance, however many addresses`, async () => {
    checkRateLimit.mockImplementation(refuse);
    for (let i = 0; i < 100; i++) {
      await POST(from(`192.0.2.${i}`, kindBody(`https://n${i}.example.com/a.js`)));
    }
    expect(checkRateLimit).toHaveBeenCalledTimes(LIMITER_CALLS_PER_MINUTE);
    expect(lines()).toEqual([]);

    // The next minute, calls are allowed again.
    checkRateLimit.mockImplementation(allow);
    vi.setSystemTime(new Date('2026-12-03T12:01:00Z'));
    await POST(from('192.0.2.200', kindBody('https://fresh.example.com/a.js')));
    expect(checkRateLimit).toHaveBeenCalledTimes(LIMITER_CALLS_PER_MINUTE + 1);
    expect(lines()).toHaveLength(1);
  });

  it('allowed calls count too', async () => {
    for (let i = 0; i < 100; i++) {
      await POST(from(`192.0.2.${i}`, kindBody(`https://a${i}.example.com/a.js`)));
    }
    expect(checkRateLimit).toHaveBeenCalledTimes(LIMITER_CALLS_PER_MINUTE);
    expect(lines()).toHaveLength(LIMITER_CALLS_PER_MINUTE);
  });

  it('after a failed answer (a database incident) no call for the cool-off, from any address; then calls again', async () => {
    checkRateLimit.mockImplementation(fail);
    await expectEmpty204(await POST(from('192.0.2.1', kindBody('https://f1.example.com/a.js'))));
    for (let i = 0; i < 30; i++) await POST(from(`192.0.2.${i + 2}`, kindBody(`https://g${i}.example.com/a.js`)));
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(lines()).toEqual([]);

    checkRateLimit.mockImplementation(allow);
    vi.setSystemTime(new Date(Date.parse('2026-12-03T12:00:00Z') + FAILED_COOL_OFF_MS));
    await POST(from('192.0.2.99', kindBody('https://f1.example.com/a.js')));
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
    // The kind kept its count through the incident.
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'f1.example.com', route: '/dashboard/inventory/[id]', count: 2 },
    ]);
  });

  it('a limiter that throws counts as failed: an empty 204, no line, and the cool-off', async () => {
    checkRateLimit.mockImplementation(async () => {
      throw new Error('boom');
    });
    await expectEmpty204(await POST(post(JSON.stringify(reportUriBody()))));
    await POST(from('192.0.2.50', kindBody('https://x.example.com/a.js')));
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(lines()).toEqual([]);
  });
});

describe('point 5: a dropped line leaves its kind due, and a flood does not wipe counts', () => {
  it('a kind a refused sender reports is still logged at once for an allowed sender', async () => {
    checkRateLimit.mockImplementation(refuse);
    await POST(from('198.51.100.66', kindBody('inline')));
    expect(lines()).toEqual([]);

    checkRateLimit.mockImplementation(allow);
    await POST(from('198.51.100.67', kindBody('inline')));
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 2 },
    ]);
  });

  it('a kind dropped over the per-minute budget is logged the next minute, with its count', async () => {
    for (let i = 0; i < LIMITER_CALLS_PER_MINUTE; i++) {
      await POST(from(`192.0.2.${i}`, kindBody(`https://b${i}.example.com/a.js`)));
    }
    await POST(from('198.51.100.70', kindBody('inline')));
    await POST(from('198.51.100.71', kindBody('inline')));
    expect(lines().some((l) => l.blocked === 'inline')).toBe(false);

    vi.setSystemTime(new Date('2026-12-03T12:01:00Z'));
    await POST(from('198.51.100.72', kindBody('inline')));
    expect(lines().filter((l) => l.blocked === 'inline')).toEqual([
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 3 },
    ]);
  });

  it('a flood of new kinds pushes out the least recently seen, never the count of a kind that keeps coming', async () => {
    const real = kindBody('inline');
    await POST(from('198.51.100.80', real)); // logged, count starts again
    expect(lines()).toHaveLength(1);

    // 250 new kinds, from a refused sender (counted, never logged).
    checkRateLimit.mockImplementation(refuse);
    const flood = (start: number) =>
      JSON.stringify(
        Array.from({ length: 20 }, (_, i) => ({
          type: 'csp-violation',
          body: { effectiveDirective: 'script-src', blockedURL: `https://z${start + i}.example.com/x.js`, documentURL: `${ORIGIN}/dashboard` },
        })),
      );
    for (let n = 0; n < 250; n += 20) await POST(from('203.0.113.66', flood(n), 'application/reports+json'));

    // The real kind keeps coming (and is not due yet: nothing logged).
    checkRateLimit.mockImplementation(allow);
    for (let i = 0; i < 3; i++) await POST(from('198.51.100.81', real));
    expect(lines()).toHaveLength(1);

    // 300 more new kinds: the held set passes its size, the oldest flood kinds go.
    checkRateLimit.mockImplementation(refuse);
    for (let n = 260; n < 560; n += 20) await POST(from('203.0.113.66', flood(n), 'application/reports+json'));

    // The real kind still has its count and still is not due before 15 minutes.
    checkRateLimit.mockImplementation(allow);
    await POST(from('198.51.100.82', real));
    expect(lines()).toHaveLength(1);
    vi.setSystemTime(new Date('2026-12-03T12:15:00Z'));
    await POST(from('198.51.100.83', real));
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 1 },
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 5 },
    ]);
  });

  it('a kind logged is only counted until 15 minutes pass; then one line with the count since', async () => {
    await POST(post(JSON.stringify(reportUriBody())));
    expect(lines()).toHaveLength(1);
    expect(checkRateLimit).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 5; i++) await POST(post(JSON.stringify(reportUriBody())));
    expect(lines()).toHaveLength(1);
    expect(checkRateLimit).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-12-03T12:15:00Z'));
    await POST(post(JSON.stringify(reportUriBody())));
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 1 },
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 6 },
    ]);
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
  });
});

describe('point 6: two posts of one new kind at once', () => {
  it('the second only counts while the first waits on the limiter: one call, one line with both reports', async () => {
    let release: (a: Answer) => void = () => {};
    checkRateLimit.mockImplementation(
      () => new Promise<Answer>((resolve) => {
        release = resolve;
      }),
    );
    const first = POST(from('198.51.100.90', kindBody('inline')));
    // Let the first post read its body and reach the limiter.
    await vi.waitFor(() => expect(checkRateLimit).toHaveBeenCalledTimes(1));
    const second = POST(from('198.51.100.91', kindBody('inline')));
    await expectEmpty204(await second);
    release({ allowed: true, count: 1, resetAt: Date.now() + 600_000 });
    await expectEmpty204(await first);

    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 2 },
    ]);
  });
});
