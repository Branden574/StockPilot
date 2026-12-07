import { describe, expect, it } from 'vitest';

import { classifyAuthProbe, shouldProbeAfterFailure } from './account-disabled-probe';

/**
 * The server answers a disabled caller with the SAME uniform 401 an anonymous
 * caller gets — deliberately, so an API probe teaches an attacker nothing. The
 * client therefore has to ask GoTrue directly, and only a structured
 * `user_banned` counts. A network blip must never lock a working account out of
 * its own app.
 */

describe('shouldProbeAfterFailure', () => {
  it('probes on 401', () => {
    expect(shouldProbeAfterFailure({ status: 401 })).toBe(true);
  });

  it('does NOT probe on 403 — that is a permission answer, not an identity one', () => {
    expect(shouldProbeAfterFailure({ status: 403 })).toBe(false);
  });

  it('does not probe on 404, 500 or a plain network error', () => {
    expect(shouldProbeAfterFailure({ status: 404 })).toBe(false);
    expect(shouldProbeAfterFailure({ status: 500 })).toBe(false);
    expect(shouldProbeAfterFailure(null)).toBe(false);
    expect(shouldProbeAfterFailure(new Error('Network request failed'))).toBe(false);
  });
});

describe('classifyAuthProbe', () => {
  it('reports disabled for the structured user_banned code', () => {
    expect(classifyAuthProbe({ data: { user: null }, error: { code: 'user_banned' } })).toBe('disabled');
  });

  it('reports active when the user still resolves', () => {
    expect(classifyAuthProbe({ data: { user: { id: 'u1' } }, error: null })).toBe('active');
  });

  it('reports unknown for any other failure — never lock someone out on a blip', () => {
    expect(classifyAuthProbe({ data: { user: null }, error: { message: 'Network request failed' } })).toBe('unknown');
    expect(classifyAuthProbe(null)).toBe('unknown');
  });

  /**
   * The fourth answer, and the one the first cut of this module did not have.
   *
   * A platform disable REVOKES the user's sessions, so by the time a device
   * probes, its own session row is gone and GoTrue answers `session_not_found`
   * (403) — or, once the access token expires and gotrue-js tries to refresh,
   * `refresh_token_not_found` (400), because auth.refresh_tokens cascades on
   * the session delete. Neither is `user_banned`, and neither ever will be:
   * a revoked client cannot read its own account status.
   *
   * Folding these into 'unknown' was the defect. 'unknown' means "change
   * nothing", so the app kept its dead session and drifted to the marketing
   * screen. They are not inconclusive at all — they are a definite answer to a
   * different question: YOUR SESSION IS GONE. That justifies a local sign-out
   * and the sign-in screen, and nothing more: the device still cannot tell a
   * disable from an ordinary sign-out-everywhere, and must not pretend it can.
   */
  it('reports signed-out when the session itself is gone', () => {
    expect(classifyAuthProbe({ data: { user: null }, error: { status: 403, code: 'session_not_found' } })).toBe(
      'signed-out',
    );
    expect(classifyAuthProbe({ data: { user: null }, error: { status: 400, code: 'refresh_token_not_found' } })).toBe(
      'signed-out',
    );
    expect(classifyAuthProbe({ data: { user: null }, error: { code: 'session_expired' } })).toBe('signed-out');
  });

  /**
   * THE SHAPE THAT ACTUALLY ARRIVES — pinned from a live run, not from the
   * wire format.
   *
   * The simulator re-run caught this: keying on `error.code` alone was still
   * not enough, because gotrue-js does not pass `session_not_found` through.
   * auth-js 2.105.1's handleError singles that one code out and rethrows it as
   * `AuthSessionMissingError`, whose constructor takes NO code
   * (`super('Auth session missing!', 'AuthSessionMissingError', 400, undefined)`).
   * So the object the app sees is `{ name: 'AuthSessionMissingError', code:
   * undefined, status: 400 }`, and a code-only classifier answered 'unknown' —
   * exactly the original defect, one layer further down. Observed on device as
   * the app falling through to "You were signed out from another device."
   *
   * `name` is a STRUCTURED discriminator, not free text: it is the same field
   * auth-js's own `isAuthSessionMissingError()` predicate tests. Every OTHER
   * session-gone code (`refresh_token_not_found`, `session_expired`) does keep
   * its `code`, so both routes have to be recognised.
   */
  /**
   * A DELETED ACCOUNT (docket B159). Deleting an account deletes its sessions
   * with it, and GoTrue checks the token's user before its session: a token
   * that is still within its lifetime is answered 403 `user_not_found` ("User
   * from sub claim in JWT does not exist"), never `session_not_found`. auth-js
   * passes the code through (only `session_not_found` is rewritten). It is a
   * definite answer from the Auth server about this token's own account: the
   * session cannot come back, so it is a signed-out device, as above. Until
   * this was listed the phone read it as 'unknown' and kept the session until
   * the token could no longer be refreshed.
   */
  it('reports signed-out for a deleted account (user_not_found)', () => {
    expect(
      classifyAuthProbe({
        data: { user: null },
        error: { name: 'AuthApiError', status: 403, code: 'user_not_found' },
      }),
    ).toBe('signed-out');
    // The code, never the sentence.
    expect(
      classifyAuthProbe({
        data: { user: null },
        error: { status: 403, message: 'User from sub claim in JWT does not exist' },
      }),
    ).toBe('unknown');
  });

  it('recognises the AuthSessionMissingError gotrue-js actually returns', () => {
    expect(
      classifyAuthProbe({
        data: { user: null },
        error: {
          name: 'AuthSessionMissingError',
          code: undefined,
          status: 400,
          message: 'Auth session missing!',
        },
      }),
    ).toBe('signed-out');
  });

  it('does NOT infer signed-out from free text either', () => {
    expect(classifyAuthProbe({ data: { user: null }, error: { message: 'session_not_found' } })).toBe('unknown');
    // The MESSAGE of the real error must not be what carries the decision.
    expect(classifyAuthProbe({ data: { user: null }, error: { message: 'Auth session missing!' } })).toBe(
      'unknown',
    );
  });

  it('does not treat any other named auth error as a dead session', () => {
    expect(
      classifyAuthProbe({ data: { user: null }, error: { name: 'AuthRetryableFetchError', status: 0 } }),
    ).toBe('unknown');
    expect(
      classifyAuthProbe({ data: { user: null }, error: { name: 'AuthApiError', code: 'bad_jwt', status: 401 } }),
    ).toBe('unknown');
  });

  it('still prefers a confirmed ban over a dead session', () => {
    // Belt and braces: if GoTrue ever answers a revoked-AND-banned user with
    // the ban, that is the better answer and it must win.
    expect(
      classifyAuthProbe({ data: { user: null }, error: { status: 403, code: 'user_banned' } }),
    ).toBe('disabled');
  });

  it('prefers a live user over a session-gone code', () => {
    expect(
      classifyAuthProbe({ data: { user: { id: 'u1' } }, error: { code: 'session_not_found' } }),
    ).toBe('active');
  });

  it('never infers a ban from free text', () => {
    expect(classifyAuthProbe({ data: { user: null }, error: { message: 'user_banned' } })).toBe('unknown');
  });

  /**
   * The web guard's third state (AccountStatusUnavailableError) mirrored here:
   * a status the server could not answer is UNREADABLE, not disabled. It must
   * deny, and it must be worded as transient — never as the disabled copy.
   */
  it('reports unavailable when the identity server itself failed', () => {
    expect(classifyAuthProbe({ data: { user: null }, error: { status: 500 } })).toBe('unavailable');
    expect(classifyAuthProbe({ data: { user: null }, error: { status: 503, code: 'unexpected_failure' } })).toBe(
      'unavailable',
    );
  });

  it('still prefers a confirmed ban over a server status', () => {
    expect(classifyAuthProbe({ data: { user: null }, error: { status: 503, code: 'user_banned' } })).toBe('disabled');
  });

  it('does not call a 4xx unavailable — those are answers, not outages', () => {
    expect(classifyAuthProbe({ data: { user: null }, error: { status: 403 } })).toBe('unknown');
  });
});
