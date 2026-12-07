import { describe, expect, it, vi } from 'vitest';

import { forwardingAuthFetch, FORWARDED_AGENT_REFUSED_TAG } from './forwarded-user-agent';

const AUTH = 'https://project.example.test/auth/v1/';
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/142.0.0.0 Safari/537.36';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
const html = (status: number) =>
  new Response('<html><body>Forbidden</body></html>', {
    status,
    headers: { 'content-type': 'text/html' },
  });

function setup(answers: Array<Response | Error>) {
  const calls: Array<{ url: string; agent: string | null }> = [];
  const base = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), agent: new Headers(init?.headers).get('user-agent') });
    const next = answers.shift()!;
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  const report = vi.fn(async (_err: unknown, _ctx: unknown) => {});
  return { calls, base, report, fetch: forwardingAuthFetch(BROWSER, AUTH, base, report) };
}
const post = (f: typeof fetch) =>
  f(`${AUTH}token?grant_type=password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"email":"a@example.test"}',
  });

describe('forwardingAuthFetch', () => {
  it('sends the browser agent to Auth, and only to Auth', async () => {
    const t = setup([json(200, { access_token: 'x' }), json(200, [])]);
    await post(t.fetch);
    await t.fetch('https://project.example.test/rest/v1/items');
    expect(t.calls[0]!.agent).toBe(BROWSER);
    expect(t.calls[1]!.agent).toBeNull();
    expect(t.report).not.toHaveBeenCalled();
  });

  it.each([
    [400, { code: 'invalid_credentials', msg: 'Invalid login credentials' }],
    [422, { error_code: 'weak_password', msg: 'weak' }],
    [429, { code: 429, error_code: 'over_request_rate_limit', msg: 'rate limit' }],
    [403, { code: 403, error_code: 'user_banned', msg: 'User is banned' }],
    [500, { code: 500, error_code: 'unexpected_failure', msg: 'boom' }],
  ])('a normal Auth answer (%s) is returned as it is and never retried', async (status, body) => {
    const t = setup([json(status, body)]);
    const res = await post(t.fetch);
    expect(res.status).toBe(status);
    expect(t.calls).toHaveLength(1);
    expect(t.report).not.toHaveBeenCalled();
  });

  it('a 429 with no Auth body is not retried either (an attempt is never doubled)', async () => {
    const t = setup([html(429)]);
    expect((await post(t.fetch)).status).toBe(429);
    expect(t.calls).toHaveLength(1);
  });

  it('an edge-style 403 with an HTML body is retried once without the browser agent, and succeeds', async () => {
    const t = setup([html(403), json(200, { access_token: 'x' })]);
    const res = await post(t.fetch);
    expect(res.status).toBe(200);
    expect(t.calls.map((c) => c.agent)).toEqual([BROWSER, null]);
  });

  it('the report is sent once, with fixed words and no agent text', async () => {
    const t = setup([html(403), json(200, {})]);
    await post(t.fetch);
    expect(t.report).toHaveBeenCalledTimes(1);
    const [err, ctx] = t.report.mock.calls[0]!;
    expect(ctx).toEqual({ tag: FORWARDED_AGENT_REFUSED_TAG, level: 'error' });
    expect(JSON.stringify([(err as Error).message, ctx])).not.toContain('Mozilla');
  });

  it('a 5xx that is not Auth speaking is retried once; a second refusal is returned, not retried again', async () => {
    const t = setup([html(502), html(502)]);
    expect((await post(t.fetch)).status).toBe(502);
    expect(t.calls).toHaveLength(2);
    expect(t.report).toHaveBeenCalledTimes(1);
  });

  it('a refusal at the network level is retried once without the agent', async () => {
    const t = setup([new TypeError('fetch failed'), json(200, {})]);
    expect((await post(t.fetch)).status).toBe(200);
    expect(t.calls.map((c) => c.agent)).toEqual([BROWSER, null]);
    expect(t.report).toHaveBeenCalledTimes(1);
  });

  it("a caller's own abort is not retried", async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const t = setup([abort]);
    await expect(post(t.fetch)).rejects.toBe(abort);
    expect(t.calls).toHaveLength(1);
    expect(t.report).not.toHaveBeenCalled();
  });
});
