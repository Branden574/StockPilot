import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthUnknownError,
  createClient,
} from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';

import {
  apiRefusalOf,
  authCheckDidNotAnswer,
  forgetApiRefusal,
  noteApiRefusal,
  tokenMayStillBeCurrent,
} from './api-refusal';

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);

function token(payload: unknown): string {
  return `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2ln`;
}

describe('authCheckDidNotAnswer: only "no verdict" counts', () => {
  it.each([
    ['a network failure or timeout (status 0)', { name: 'AuthRetryableFetchError', status: 0 }],
    ['a retryable 500', { name: 'AuthRetryableFetchError', status: 500 }],
    ['a retryable 504', { name: 'AuthRetryableFetchError', status: 504 }],
    ['a 5xx outside the retry list', { name: 'AuthApiError', status: 505 }],
    ['a rate limit', { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit' }],
  ])('%s: no verdict', (_label, error) => {
    expect(authCheckDidNotAnswer(error)).toBe(true);
  });

  it.each([
    ['no error', null],
    ['undefined', undefined],
    ['a string', 'AuthRetryableFetchError'],
    ['a refused token', { name: 'AuthApiError', status: 401, code: 'bad_jwt' }],
    ['an expired token', { name: 'AuthApiError', status: 403, code: 'bad_jwt' }],
    ['a banned account', { name: 'AuthApiError', status: 403, code: 'user_banned' }],
    ['a session that no longer exists', { name: 'AuthSessionMissingError', status: 400 }],
    ['an answer that was not JSON', { name: 'AuthUnknownError' }],
    ['an API error with no status', { name: 'AuthApiError' }],
    ['a plain Error', new Error('socket hang up')],
  ])('%s: a verdict, or nothing to judge', (_label, error) => {
    expect(authCheckDidNotAnswer(error)).toBe(false);
  });
});

/**
 * The installed auth-js's own answers: a real client asks a fake auth server
 * for the user, and the error getUser returns beside the null user is what
 * withApiContext judges. No network call leaves the test.
 */
describe('authCheckDidNotAnswer on the errors the installed auth-js returns', () => {
  function clientAnswering(answer: () => Promise<Response>) {
    return createClient('https://example.supabase.co', 'made-up-anon-key', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: () => answer() },
    });
  }
  const json = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const html = (status: number) => async () =>
    new Response('<html><body>Error</body></html>', {
      status,
      headers: { 'content-type': 'text/html' },
    });

  it.each([
    [
      'no answer at all',
      async () => {
        throw new TypeError('fetch failed');
      },
      AuthRetryableFetchError,
    ],
    ['a 503 in JSON', json(503, { message: 'unavailable' }), AuthRetryableFetchError],
    ['a 502 page that is not JSON', html(502), AuthRetryableFetchError],
    ['a 500 in JSON', json(500, { message: 'boom' }), AuthRetryableFetchError],
    [
      'a 429 in JSON',
      json(429, { code: 'over_request_rate_limit', message: 'rate limit' }),
      AuthApiError,
    ],
    ['a 505 in JSON', json(505, { message: 'not supported' }), AuthApiError],
  ])('%s: no verdict (the retryable 503)', async (_l, answer, kind) => {
    const { data, error } = await clientAnswering(answer).auth.getUser('a.b.c');
    expect(data.user).toBeNull();
    expect(error).toBeInstanceOf(kind);
    expect(authCheckDidNotAnswer(error)).toBe(true);
  });

  it.each([
    ['a 429 page that is not JSON', html(429), AuthUnknownError],
    ['a 505 page that is not JSON', html(505), AuthUnknownError],
    [
      'a refused token (403 bad_jwt)',
      json(403, { code: 'bad_jwt', message: 'invalid JWT' }),
      AuthApiError,
    ],
    [
      'a session that is gone (403 session_not_found)',
      json(403, { code: 'session_not_found', message: 'Session not found' }),
      AuthApiError,
    ],
  ])('%s: a verdict (the 401)', async (_l, answer, kind) => {
    const { data, error } = await clientAnswering(answer).auth.getUser('a.b.c');
    expect(data.user).toBeNull();
    expect(error).toBeInstanceOf(kind);
    expect(authCheckDidNotAnswer(error)).toBe(false);
  });
});

describe('tokenMayStillBeCurrent: the shape and the token own expiry, unverified', () => {
  it('a token of the right shape whose exp is ahead', () => {
    expect(tokenMayStillBeCurrent(token({ exp: NOW / 1000 + 60 }), NOW)).toBe(true);
  });

  it.each([
    ['expired', token({ exp: NOW / 1000 - 1 })],
    ['expiring this very second', token({ exp: NOW / 1000 })],
    ['no exp', token({ sub: 'x' })],
    ['exp not a number', token({ exp: '9999999999' })],
    ['a payload that is not an object', token('text')],
    ['a payload that is null', token(null)],
    ['two parts', 'abc.def'],
    ['four parts', 'a.b.c.d'],
    ['characters outside base64url', `${token({ exp: NOW / 1000 + 60 })}=`],
    ['a payload that is not JSON', 'a.b.c'],
    ['empty', ''],
    ['too long', `${'a'.repeat(16_385)}.b.c`],
  ])('%s: no', (_label, tok) => {
    expect(tokenMayStillBeCurrent(tok, NOW)).toBe(false);
  });
});

describe('the marks', () => {
  const req = () => new Request('https://app.test/api/v1/x');

  it('are kept per request object, and forgotten on request', () => {
    const a = req();
    const b = req();
    noteApiRefusal(a, 'account_disabled');
    expect(apiRefusalOf(a)).toBe('account_disabled');
    expect(apiRefusalOf(b)).toBeNull();
    noteApiRefusal(a, 'auth_unavailable');
    expect(apiRefusalOf(a)).toBe('auth_unavailable');
    forgetApiRefusal(a);
    expect(apiRefusalOf(a)).toBeNull();
  });

  it('no request: nothing to mark, nothing marked', () => {
    noteApiRefusal(undefined, 'account_disabled');
    forgetApiRefusal(undefined);
    expect(apiRefusalOf(undefined)).toBeNull();
  });
});
