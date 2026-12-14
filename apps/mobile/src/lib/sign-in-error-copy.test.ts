import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { CONNECTION_FAILURE_COPY } from './connection-copy';
import { codeCheckErrorMessage, MFA_CODE_REFUSED, signInErrorMessage } from './sign-in-error-copy';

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

/**
 * N43 (the #982 follow-up): the authenticator-code step showed the auth
 * client's own text on a gateway timeout, raw JSON one screen after the
 * password step said the connection sentence. Words only: the same two
 * returns, the same refusals, nobody is signed in or out differently.
 */
describe('the authenticator-code step (verifyMfa) says the same sentences', () => {
  const src = readFileSync(path.resolve(__dirname, './auth-context.tsx'), 'utf8');
  const start = src.indexOf("const verifyMfa: AuthState['verifyMfa']");
  const end = src.indexOf('// A second tap while the first sign-out', start);
  const body = src.slice(start, end);

  it('finds the step', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
  });

  it('words a failed challenge and a failed check through signInErrorMessage', () => {
    expect(body).toContain('signInErrorMessage(challengeErr)');
    expect(body).toContain('return { error: codeCheckErrorMessage(verifyErr) };');
  });

  it('never returns the client text as it comes', () => {
    expect(body).not.toContain('verifyErr.message');
    expect(body).not.toContain('challengeErr?.message');
  });

  it('keeps the fixed sentence when the challenge came back empty with no error', () => {
    expect(body).toContain("'Could not start the challenge. Try again.'");
  });

  it('still looks into a vanished factor before it words the error', () => {
    expect(body.indexOf('reconcileIfFactorGone(challengeErr)')).toBeLessThan(
      body.indexOf('signInErrorMessage(challengeErr)'),
    );
    expect(body.indexOf('reconcileIfFactorGone(verifyErr)')).toBeLessThan(
      body.indexOf('codeCheckErrorMessage(verifyErr)'),
    );
  });

  it('says the connection sentence for a gateway answer and keeps every refusal\'s own sentence', () => {
    for (const status of [502, 503, 504, 520, 521, 522, 523, 524, 530]) {
      expect(signInErrorMessage(retryable('{"code":' + status + '}', status))).toBe(
        CONNECTION_FAILURE_COPY,
      );
    }
    // A thrown request and an unreadable 2xx answer both carry status 0.
    expect(signInErrorMessage(retryable('Network request failed', 0))).toBe(CONNECTION_FAILURE_COPY);
    for (const [message, status] of [
      ['Invalid TOTP code entered', 400],
      ['Request rate limit reached', 429],
      ['Factor not found', 404],
      ['Unexpected failure', 500],
    ] as const) {
      const refused = Object.assign(new Error(message), { name: 'AuthApiError', status });
      expect(signInErrorMessage(refused)).toBe(message);
    }
  });
});

// S151: a wrong authenticator code says the app's own sentence, the web's.
describe('codeCheckErrorMessage', () => {
  const answered = (message: string, code: string, status: number) =>
    Object.assign(new Error(message), { name: 'AuthApiError', code, status });

  it('is the web code page sentence, word for word', () => {
    const web = readFileSync(
      path.resolve(__dirname, '../../../web/src/lib/auth/mfa-code-attempts.ts'),
      'utf8',
    );
    expect(web).toContain(`'${MFA_CODE_REFUSED}'`);
    expect(MFA_CODE_REFUSED).toBe('That code is not valid. Check your authenticator app and try again.');
  });

  it('words a code the server judged wrong by its code, whatever its text says', () => {
    expect(codeCheckErrorMessage(answered('Some other provider text', 'mfa_verification_failed', 422))).toBe(
      MFA_CODE_REFUSED,
    );
    expect(codeCheckErrorMessage(answered('Invalid TOTP code entered', 'mfa_verification_failed', 400))).toBe(
      MFA_CODE_REFUSED,
    );
  });

  it('never words by text: the provider sentence under another code is left as it was', () => {
    expect(codeCheckErrorMessage(answered('Invalid TOTP code entered', 'validation_failed', 400))).toBe(
      'Invalid TOTP code entered',
    );
    expect(codeCheckErrorMessage(retryable('Network request failed', 0))).toBe(CONNECTION_FAILURE_COPY);
  });
});

// The text-size policy for the sentence the code screen shows: body copy, never
// capped and never cut to a line count, inside the shell that scrolls.
describe('the code screen draws the refusal as uncapped, wrapping body copy', () => {
  const src = readFileSync(
    path.resolve(__dirname, '../components/mfa-challenge-screen.tsx'),
    'utf8',
  );
  const at = src.indexOf('{error ? (');
  const block = src.slice(at, src.indexOf(') : null}', at));
  it('has no line limit and no size cap on the error', () => {
    expect(at).toBeGreaterThan(-1);
    expect(block).toContain('<Body size={13} color={c.critText}');
    expect(block).not.toContain('numberOfLines');
    expect(block).not.toContain('maxFontSizeMultiplier');
  });
});
