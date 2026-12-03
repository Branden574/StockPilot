// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /api/csp-report (docket B17, step 1): where browsers send what the
 * report-only policy would have blocked. Pinned here: it drops oversized,
 * malformed and foreign bodies without asking the limiter; it keeps only the
 * directive, the blocked host, the route pattern and a count (never a query
 * string, an id, a token, a sample or the policy's nonce); it logs a kind
 * once per 15 minutes per instance with the count since; it asks the rate
 * limiter only when a line is due and logs nothing when refused; and every
 * answer is the same empty 204.
 */

const checkRateLimit = vi.fn(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 1000 }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...(a as [])),
}));
vi.mock('@/lib/client-ip', () => ({ clientIpFromRequest: () => '203.0.113.7' }));

import { __resetCspReportTallyForTests, CSP_REPORT_BODY_LIMIT } from '@/lib/security/csp-report';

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

  it('a body over the limit with no declared length (padded JSON)', async () => {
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

  it('only the first 20 reports of a long batch are read', async () => {
    const batch = Array.from({ length: 40 }, (_, i) => reportToEntry({ blockedURL: `https://h${i}.example.com/a.js` }));
    // Kept under the body limit: trim each entry.
    const small = batch.map((e) => ({ type: e.type, body: { effectiveDirective: 'script-src-elem', blockedURL: e.body.blockedURL, documentURL: `${ORIGIN}/dashboard` } }));
    const text = JSON.stringify(small);
    expect(text.length).toBeLessThan(CSP_REPORT_BODY_LIMIT);
    await POST(post(text, 'application/reports+json'));
    const got = lines();
    expect(got).toHaveLength(20);
    expect(got.map((l) => l.blocked)).toEqual(Array.from({ length: 20 }, (_, i) => `h${i}.example.com`));
  });
});

describe('the log stays small: the tally and the limiter', () => {
  it('a kind already logged is only counted, with no limiter call, until 15 minutes pass; then one line with the count since', async () => {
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

  it('a refused address logs nothing, keeps the count for a later line, and does not ask again on every report', async () => {
    checkRateLimit.mockImplementation(async () => ({ allowed: false, count: 31, resetAt: Date.now() + 1000 }));
    await POST(post(JSON.stringify(reportUriBody())));
    await POST(post(JSON.stringify(reportUriBody())));
    expect(lines()).toEqual([]);
    expect(checkRateLimit).toHaveBeenCalledTimes(1);

    checkRateLimit.mockImplementation(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 1000 }));
    vi.setSystemTime(new Date('2026-12-03T12:15:00Z'));
    await POST(post(JSON.stringify(reportUriBody())));
    expect(lines()).toEqual([
      { directive: 'script-src-elem', blocked: 'inline', route: '/dashboard/inventory/[id]', count: 3 },
    ]);
  });

  it('a limiter that cannot answer (fail closed) logs nothing and the post still gets its 204', async () => {
    checkRateLimit.mockImplementation(async () => ({ allowed: false, count: 30, resetAt: 0, failed: true } as never));
    await expectEmpty204(await POST(post(JSON.stringify(reportUriBody()))));
    expect(lines()).toEqual([]);
  });

  it('a limiter that throws is swallowed: still an empty 204', async () => {
    checkRateLimit.mockImplementation(async () => {
      throw new Error('boom');
    });
    await expectEmpty204(await POST(post(JSON.stringify(reportUriBody()))));
    expect(lines()).toEqual([]);
  });

  it('at most 60 lines a minute leave one instance, however many addresses send; past that the limiter is not asked', async () => {
    for (let i = 0; i < 80; i++) {
      await POST(post(JSON.stringify(reportUriBody({ 'blocked-uri': `https://h${i}.example.com/a.js` }))));
    }
    expect(lines()).toHaveLength(60);
    expect(checkRateLimit).toHaveBeenCalledTimes(60);

    vi.setSystemTime(new Date('2026-12-03T12:01:00Z'));
    await POST(post(JSON.stringify(reportUriBody({ 'blocked-uri': 'https://new.example.com/a.js' }))));
    expect(lines()).toHaveLength(61);
  });
});
