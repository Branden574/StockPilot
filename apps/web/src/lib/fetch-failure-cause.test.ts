import { describe, expect, it } from 'vitest';

import { describeFetchFailure, storageFailureCause } from './fetch-failure-cause';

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

describe('storageFailureCause: names plus the HTTP status', () => {
  const api = (fields: Record<string, unknown>) =>
    Object.assign(new Error('a message that must not appear'), { name: 'StorageApiError', ...fields });
  const NAMES = 'cause.code=- cause.name=- cause.syscall=-';

  it('prints the status a storage answer carries: 429, 503, 404', () => {
    expect(storageFailureCause(api({ status: 429, statusCode: '429' }))).toBe(
      `name=StorageApiError ${NAMES} status=429`,
    );
    expect(storageFailureCause(api({ status: 503 }))).toBe(`name=StorageApiError ${NAMES} status=503`);
    expect(storageFailureCause(api({ status: 404, statusCode: '404' }))).toContain('status=404');
  });

  it('falls back to a statusCode of exactly three digits in range', () => {
    expect(storageFailureCause(api({ statusCode: '502' }))).toContain('status=502');
    expect(storageFailureCause(api({ status: 'text', statusCode: '502' }))).toContain('status=502');
    expect(storageFailureCause(api({ statusCode: '0502' }))).toContain('status=-');
    expect(storageFailureCause(api({ statusCode: '99' }))).toContain('status=-');
    expect(storageFailureCause(api({ statusCode: '600' }))).toContain('status=-');
    expect(storageFailureCause(api({ statusCode: 'NoSuchBucket' }))).toContain('status=-');
  });

  it('leaves out a status that is text, not an integer, or out of range', () => {
    for (const status of ['429', 'Too Many Requests', 429.5, 99, 600, 1e12, -1, NaN, Infinity, null, {}]) {
      expect(storageFailureCause(api({ status }))).toContain('status=-');
    }
  });

  it('survives a status getter that throws', () => {
    const hostile = api({});
    Object.defineProperty(hostile, 'status', {
      get() {
        throw new Error('no reading');
      },
    });
    expect(storageFailureCause(hostile)).toBe(`name=StorageApiError ${NAMES} status=-`);
  });

  it('an error that wraps the thrown one: names from the wrapped error, status only from the outer one', () => {
    const thrown = Object.assign(new TypeError('fetch failed'), { status: 503 });
    (thrown as { cause?: unknown }).cause = { code: 'EBUSY', syscall: 'getaddrinfo' };
    const wrapper = Object.assign(new Error('fetch failed'), {
      name: 'StorageUnknownError',
      originalError: thrown,
    });
    expect(storageFailureCause(wrapper)).toBe(
      'name=TypeError cause.code=EBUSY cause.name=- cause.syscall=getaddrinfo status=-',
    );
    expect(storageFailureCause(Object.assign(wrapper, { status: 500 }))).toContain('status=500');
  });

  it('a value that is not an error still has the shape', () => {
    expect(storageFailureCause(null)).toBe(`name=- ${NAMES} status=-`);
    expect(storageFailureCause('boom')).toBe(`name=- ${NAMES} status=-`);
  });

  it('never prints a message or an address', () => {
    const out = storageFailureCause(
      api({ status: 429, statusCode: '429', error: 'https://files.example.test/a?token=SECRET-TOKEN-123' }),
    );
    expect(out).not.toContain('SECRET-TOKEN-123');
    expect(out).not.toContain('message');
  });
});
