import { beforeEach, describe, expect, it, vi } from 'vitest';

import { newSignTally, runWithSignTally } from './sign-tally';
import {
  STORAGE_SIGN_CONCURRENCY,
  StorageSignTimeoutError,
  storageSignSlotState,
  withStorageSignSlot,
} from './storage-sign-limiter';

/**
 * The shared signing limiter names the cause of a failed single call in one
 * line, and hands the result or the rejection on exactly as before. Made-up
 * values only.
 */

const SECRET = 'SECRET-TOKEN-123';
const ADDRESS = `https://files.example.test/storage/v1/object/sign/item-images/x.webp?token=${SECRET}`;

function storageError(code: string) {
  const thrown = new TypeError(`fetch failed ${ADDRESS}`);
  (thrown as { cause?: unknown }).cause = Object.assign(new Error(ADDRESS), { code, syscall: 'x' });
  return Object.assign(new Error(`message with ${ADDRESS}`), {
    name: 'StorageUnknownError',
    originalError: thrown,
  });
}

let warn: { mock: { calls: unknown[][] } };
const lines = () => warn.mock.calls.map((c) => c.map(String).join(' '));

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('withStorageSignSlot: failed single calls', () => {
  it('an error result: one line with the cause names only, the same object handed on', async () => {
    const result = { data: null, error: storageError('EBUSY') };
    const out = await withStorageSignSlot(async () => result);
    expect(out).toBe(result);
    expect(lines()).toEqual([
      '[storage-sign] call failed: name=TypeError cause.code=EBUSY cause.name=Error cause.syscall=x status=-',
    ]);
    for (const leak of [SECRET, 'files.example.test', 'message with', '/object/sign']) {
      expect(lines()[0]).not.toContain(leak);
    }
  });

  it('an answer carrying an HTTP status: the status is in the line', async () => {
    const error = Object.assign(new Error(`rate ${ADDRESS}`), {
      name: 'StorageApiError',
      status: 429,
      statusCode: '429',
    });
    const result = { data: null, error };
    expect(await withStorageSignSlot(async () => result)).toBe(result);
    expect(lines()).toEqual([
      '[storage-sign] call failed: name=StorageApiError cause.code=- cause.name=- cause.syscall=- status=429',
    ]);
  });

  it('a rejection: one line, and the very same error object rejects', async () => {
    const err = storageError('ECONNRESET');
    await expect(withStorageSignSlot(() => Promise.reject(err))).rejects.toBe(err);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toContain('cause.code=ECONNRESET');
  });

  it('a synchronous throw is the same rejection', async () => {
    const err = new Error('boom');
    await expect(
      withStorageSignSlot(() => {
        throw err;
      }),
    ).rejects.toBe(err);
    expect(lines()).toHaveLength(1);
  });

  it('a success, or a result with no error, writes no line and returns the same value', async () => {
    const ok = { data: { signedUrl: 'https://signed.test/x' }, error: null };
    expect(await withStorageSignSlot(async () => ok)).toBe(ok);
    expect(await withStorageSignSlot(async () => 'plain')).toBe('plain');
    expect(await withStorageSignSlot(async () => null)).toBeNull();
    expect(lines()).toEqual([]);
  });

  it('a result whose error property throws on read is handed on and writes no line', async () => {
    const hostile = {
      get error(): unknown {
        throw new Error('no reading');
      },
    };
    expect(await withStorageSignSlot(async () => hostile)).toBe(hostile);
    expect(lines()).toEqual([]);
  });

  it('a call labelled batch writes no line and is not counted as a single', async () => {
    const tally = newSignTally();
    await runWithSignTally(tally, async () => {
      await withStorageSignSlot(async () => ({ error: storageError('EBUSY') }), { batch: true });
    });
    expect(lines()).toEqual([]);
    expect(tally.singleCalls).toBe(0);
    expect(tally.singleFailed).toBe(0);
  });

  it('takes and frees slots as before, on success, error result, rejection and timeout', async () => {
    await withStorageSignSlot(async () => ({ error: storageError('EBUSY') }));
    await withStorageSignSlot(() => Promise.reject(new Error('x'))).catch(() => {});
    expect(storageSignSlotState()).toEqual({ inFlight: 0, waiting: 0 });

    vi.useFakeTimers();
    try {
      const pending = withStorageSignSlot(() => new Promise<never>(() => {}));
      const settled = pending.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(await settled).toBeInstanceOf(StorageSignTimeoutError);
    } finally {
      vi.useRealTimers();
    }
    expect(storageSignSlotState()).toEqual({ inFlight: 0, waiting: 0 });
    expect(lines().some((l) => l.includes('name=StorageSignTimeoutError'))).toBe(true);
  });

  it('still never runs more than the cap at once, and queues the rest', async () => {
    const release: Array<() => void> = [];
    const calls = Array.from({ length: STORAGE_SIGN_CONCURRENCY + 3 }, () =>
      withStorageSignSlot(() => new Promise<void>((r) => release.push(r))),
    );
    await Promise.resolve();
    expect(storageSignSlotState()).toEqual({ inFlight: STORAGE_SIGN_CONCURRENCY, waiting: 3 });
    while (release.length > 0 || storageSignSlotState().inFlight > 0) {
      release.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    }
    await Promise.all(calls);
    expect(storageSignSlotState()).toEqual({ inFlight: 0, waiting: 0 });
  });

  it('counts single calls and failed ones inside a run', async () => {
    const tally = newSignTally();
    await runWithSignTally(tally, async () => {
      await withStorageSignSlot(async () => ({ error: null }));
      await withStorageSignSlot(async () => ({ error: storageError('EBUSY') }));
      await withStorageSignSlot(() => Promise.reject(new Error('x'))).catch(() => {});
    });
    expect(tally).toMatchObject({ singleCalls: 3, singleFailed: 2 });
  });
});
