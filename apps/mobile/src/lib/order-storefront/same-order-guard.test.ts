import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SAME_ORDER_READ_TIMEOUT_MS, readWithin } from './same-order-guard';

describe('the identical-order read never holds Submit for long', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('answers with what the read returns when it is quick', async () => {
    await expect(readWithin(async () => [1, 2], SAME_ORDER_READ_TIMEOUT_MS)).resolves.toEqual([1, 2]);
  });

  it('answers null when the read fails', async () => {
    await expect(readWithin(async () => { throw new Error('x'); }, 1000)).resolves.toBeNull();
  });

  it('answers null after the time limit when the read has not answered, and ignores its late answer', async () => {
    let late!: (v: number[]) => void;
    const slow = new Promise<number[]>((r) => (late = r));
    const p = readWithin(() => slow, 3000);
    await vi.advanceTimersByTimeAsync(2999);
    let done = false;
    void p.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBeNull();
    late([9]);
  });

  it('is about three seconds', () => {
    expect(SAME_ORDER_READ_TIMEOUT_MS).toBe(3000);
  });
});
