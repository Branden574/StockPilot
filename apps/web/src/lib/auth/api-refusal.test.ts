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
