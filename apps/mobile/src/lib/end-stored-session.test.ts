import { describe, expect, it, vi } from 'vitest';

import { endStoredSessionOnServer } from './end-stored-session';

/**
 * Ending a removed session on the auth server: the requests, their order and
 * their bounds. fetch is injected; nothing is stored.
 */

const AUTH = 'https://project-ref.example.test/auth/v1';

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined; redirect: unknown };

function server(answers: (Response | Error | 'hang')[]) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body as string | undefined,
      redirect: init?.redirect,
    });
    const a = answers[calls.length - 1];
    if (a === 'hang') {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    if (a instanceof Error) throw a;
    return a ?? new Response(null, { status: 204 });
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const run = (
  s: ReturnType<typeof server>,
  tokens: { accessToken: string | null; refreshToken: string | null },
  timeoutMs?: number,
) =>
  endStoredSessionOnServer({
    authUrl: AUTH,
    publicKey: 'public-value-for-tests',
    ...tokens,
    fetchImpl: s.fetchImpl,
    timeoutMs,
  });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('endStoredSessionOnServer', () => {
  it('logout accepted: one request, the one auth-js sends for a local sign-out', async () => {
    const s = server([new Response(null, { status: 204 })]);
    await run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]).toMatchObject({
      url: `${AUTH}/logout?scope=local`,
      method: 'POST',
      redirect: 'error',
      body: undefined,
    });
    expect(s.calls[0].headers).toMatchObject({
      authorization: 'Bearer access-1',
      apikey: 'public-value-for-tests',
      'x-supabase-api-version': '2024-01-01',
    });
  });

  it('never the global scope', async () => {
    const s = server([]);
    await run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(s.calls.every((c) => !c.url.includes('scope=global'))).toBe(true);
  });

  it('logout refused as expired (401) with a refresh token: refresh, then logout with the new token', async () => {
    const s = server([json(401, { code: 'bad_jwt' }), json(200, { access_token: 'access-2', refresh_token: 'refresh-2' }), new Response(null, { status: 204 })]);
    await run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(s.calls.map((c) => c.url)).toEqual([
      `${AUTH}/logout?scope=local`,
      `${AUTH}/token?grant_type=refresh_token`,
      `${AUTH}/logout?scope=local`,
    ]);
    expect(s.calls[1].body).toBe(JSON.stringify({ refresh_token: 'refresh-1' }));
    expect(s.calls[2].headers.authorization).toBe('Bearer access-2');
  });

  it('logout refused with 403: the same refresh then logout', async () => {
    const s = server([json(403, {}), json(200, { access_token: 'access-2' })]);
    await run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(s.calls).toHaveLength(3);
  });

  it('logout refused and no refresh token: one request', async () => {
    const s = server([json(401, {})]);
    await run(s, { accessToken: 'access-1', refreshToken: null });
    expect(s.calls).toHaveLength(1);
  });

  it('a refusal that is neither 401 nor 403 is not followed by a refresh', async () => {
    const s = server([json(500, {})]);
    await run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(s.calls).toHaveLength(1);
  });

  it('refresh refused: two requests, no third', async () => {
    const s = server([json(401, {}), json(400, { code: 'refresh_token_not_found' })]);
    await run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(s.calls).toHaveLength(2);
  });

  it('second logout refused: nothing more is sent', async () => {
    const s = server([json(401, {}), json(200, { access_token: 'access-2' }), json(401, {})]);
    await run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(s.calls).toHaveLength(3);
  });

  it('a network failure is swallowed and nothing is retried', async () => {
    const s = server([new TypeError('Network request failed')]);
    await expect(run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' })).resolves.toBeUndefined();
    expect(s.calls).toHaveLength(1);
  });

  it('a request that never answers is aborted at the bound and swallowed', async () => {
    const s = server(['hang']);
    await expect(run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' }, 30)).resolves.toBeUndefined();
    expect(s.calls).toHaveLength(1);
  });

  it('no tokens: no request', async () => {
    const s = server([]);
    await run(s, { accessToken: null, refreshToken: null });
    expect(s.calls).toHaveLength(0);
  });

  it('a refresh answer without an access token ends it there', async () => {
    const s = server([json(401, {}), json(200, {})]);
    await run(s, { accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(s.calls).toHaveLength(2);
  });
});
