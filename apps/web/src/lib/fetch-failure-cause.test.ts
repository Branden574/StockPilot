import { describe, expect, it } from 'vitest';

import { describeFetchFailure } from './fetch-failure-cause';

/**
 * The cause of a failed outbound request, as a short fixed-shape text built
 * only from four short names. Never a message, an address or a header.
 * Made-up values only.
 */

function failedFetch(cause: unknown): Error {
  const err = new TypeError('fetch failed');
  (err as { cause?: unknown }).cause = cause;
  return err;
}

describe('describeFetchFailure', () => {
  it('names the error, the cause code, the cause name and the syscall', () => {
    const cause = Object.assign(new Error('getaddrinfo EBUSY'), {
      code: 'EBUSY',
      syscall: 'getaddrinfo',
    });
    expect(describeFetchFailure(failedFetch(cause))).toBe(
      'name=TypeError cause.code=EBUSY cause.name=Error cause.syscall=getaddrinfo',
    );
  });

  it('describes a timeout by its name alone', () => {
    const err = new DOMException('The operation timed out.', 'TimeoutError');
    expect(describeFetchFailure(err)).toBe(
      'name=TimeoutError cause.code=- cause.name=- cause.syscall=-',
    );
  });

  it('leaves out a code that is long or holds an address', () => {
    const long = failedFetch({ code: 'E'.repeat(41), name: 'Err' });
    expect(describeFetchFailure(long)).toBe('name=TypeError cause.code=- cause.name=Err cause.syscall=-');
    const url = failedFetch({ code: 'https://files.example.test/a?token=abc', syscall: 'a b' });
    expect(describeFetchFailure(url)).toBe('name=TypeError cause.code=- cause.name=- cause.syscall=-');
  });

  it('keeps a name of exactly 40 characters and drops one of 41', () => {
    expect(describeFetchFailure(failedFetch({ code: 'A'.repeat(40) }))).toContain(
      `cause.code=${'A'.repeat(40)}`,
    );
    expect(describeFetchFailure(failedFetch({ code: 'A'.repeat(41) }))).toContain('cause.code=-');
  });

  it('answers a value that is not an error with the same shape', () => {
    const blank = 'name=- cause.code=- cause.name=- cause.syscall=-';
    expect(describeFetchFailure('boom')).toBe(blank);
    expect(describeFetchFailure(null)).toBe(blank);
    expect(describeFetchFailure(undefined)).toBe(blank);
    expect(describeFetchFailure(42)).toBe(blank);
    expect(describeFetchFailure({ name: 12, cause: 'x' })).toBe(blank);
  });

  it('survives a cause whose properties throw when read', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('no reading');
        },
      },
    );
    const out = describeFetchFailure(failedFetch(hostile));
    expect(out).toBe('name=TypeError cause.code=- cause.name=- cause.syscall=-');
    const hostileError = new Proxy(new Error('x'), {
      get() {
        throw new Error('no reading');
      },
    });
    expect(describeFetchFailure(hostileError)).toBe(
      'name=- cause.code=- cause.name=- cause.syscall=-',
    );
  });

  it('never prints a message, an address or a token', () => {
    const address = 'https://files.example.test/object/sign/bucket/a/b.webp?token=SECRET-TOKEN-123';
    const cause = Object.assign(new Error(`connect failed for ${address}`), { code: 'ECONNRESET' });
    const err = new TypeError(`fetch failed ${address}`);
    (err as { cause?: unknown }).cause = cause;
    const out = describeFetchFailure(err);
    expect(out).toContain('cause.code=ECONNRESET');
    for (const leak of ['SECRET-TOKEN-123', 'files.example.test', 'https', 'connect failed', 'fetch failed', '/object/sign']) {
      expect(out).not.toContain(leak);
    }
  });
});
