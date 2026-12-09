import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { CONNECTION_FAILURE_COPY } from './connection-copy';
import { signInErrorMessage } from './sign-in-error-copy';

/**
 * N15: when the gateway timed out (or the phone had no connection) the
 * password sign-in showed the auth client's own text, which for a gateway
 * answer is raw JSON. Only the sentence shown changes; who can sign in does
 * not.
 */
const retryable = (message: string, status: number) =>
  Object.assign(new Error(message), { name: 'AuthRetryableFetchError', status });

describe('signInErrorMessage', () => {
  it('says the existing connection sentence for a gateway timeout, never the body', () => {
    const gateway = retryable('{"code":504,"error_code":"request_timeout","msg":"Gateway timed out"}', 504);
    expect(signInErrorMessage(gateway)).toBe(CONNECTION_FAILURE_COPY);
  });

  it('says it for a request that never got an answer (status 0)', () => {
    expect(signInErrorMessage(retryable('Network request failed', 0))).toBe(CONNECTION_FAILURE_COPY);
  });

  it('keeps the server sentence for an answered refusal', () => {
    const refused = Object.assign(new Error('Invalid login credentials'), {
      name: 'AuthApiError',
      status: 400,
    });
    expect(signInErrorMessage(refused)).toBe('Invalid login credentials');
  });

  it('is wired into signIn on the error path only, after the disabled-account branch', () => {
    const src = readFileSync(path.resolve(__dirname, './auth-context.tsx'), 'utf8');
    expect(src).toContain('return { error: signInErrorMessage(error) };');
    expect(src.indexOf("code === 'user_banned'")).toBeLessThan(
      src.indexOf('signInErrorMessage(error)'),
    );
    expect(src).not.toContain('return { error: error.message };');
  });
});
