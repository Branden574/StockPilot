import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BURST_READ_WINDOW_MS, createBurstReader } from './burst-reader';

/**
 * The phone's copy of the web bell's rule (components/dashboard/notification-bell
 * requestRefresh): 500 ms leading, one trailing, and, added here, at most one
 * read in flight. Fake timers; a read is a promise the test settles.
 */
function setup(readMs = 0) {
  const read = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        if (readMs === 0) resolve();
        else setTimeout(resolve, readMs);
      }),
  );
  const reader = createBurstReader(read);
  return { read, reader };
}

describe('createBurstReader', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the window is 500 ms, as the web bell', () => {
    expect(BURST_READ_WINDOW_MS).toBe(500);
  });

  it('the first event reads at once', async () => {
    const { read, reader } = setup();
    reader.request();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a burst of 100 events gives exactly 2 reads: the first at once, one trailing after the window', async () => {
    const { read, reader } = setup();
    for (let i = 0; i < 100; i++) reader.request();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a burst spread over 400 ms still gives 2 reads, the last after the last event', async () => {
    const { read, reader } = setup();
    for (let i = 0; i < 5; i++) {
      reader.request();
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(2000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('an event while a read is out gives one trailing read, never a second read at the same time', async () => {
    const { read, reader } = setup(800);
    reader.request();
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600);
    reader.request();
    reader.request();
    await vi.advanceTimersByTimeAsync(100);
    // The window is over but the first read is still out: nothing starts.
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    // The first read ended at 800 ms; the trailing read runs then.
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('never two reads in flight at once, whatever the events do', async () => {
    let out = 0;
    let most = 0;
    const read = vi.fn(async () => {
      out++;
      most = Math.max(most, out);
      await new Promise((r) => setTimeout(r, 1200));
      out--;
    });
    const reader = createBurstReader(read);
    for (let t = 0; t < 10_000; t += 50) {
      reader.request();
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(5000);
    expect(most).toBe(1);
    expect(read.mock.calls.length).toBeGreaterThan(2);
  });

  it('an event after a quiet window reads at once again', async () => {
    const { read, reader } = setup();
    reader.request();
    await vi.advanceTimersByTimeAsync(600);
    reader.request();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('the last state always arrives: the trailing read starts after the last event', async () => {
    const { read, reader } = setup();
    reader.request();
    await vi.advanceTimersByTimeAsync(300);
    reader.request();
    const lastEventAt = Date.now();
    let trailingAt = 0;
    read.mockImplementation(async () => {
      trailingAt = Date.now();
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(trailingAt).toBeGreaterThanOrEqual(lastEventAt);
  });

  it('cancel drops the pending trailing read', async () => {
    const { read, reader } = setup();
    reader.request();
    reader.request();
    reader.cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('cancel leaves no timer behind', async () => {
    const { reader } = setup();
    reader.request();
    reader.request();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancel while a read is out: the owed trailing read does not start when it ends', async () => {
    const { read, reader } = setup(800);
    reader.request();
    reader.request();
    reader.cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('an event after cancel reads nothing', async () => {
    const { read, reader } = setup();
    reader.cancel();
    reader.request();
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).not.toHaveBeenCalled();
  });

  it('now() reads at once even inside the window, and a read it started leaves no second one owed', async () => {
    const { read, reader } = setup();
    reader.request();
    await vi.advanceTimersByTimeAsync(10);
    reader.request();
    expect(vi.getTimerCount()).toBe(1);
    await reader.now();
    expect(vi.getTimerCount()).toBe(0);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('now() while a read is out joins that read and starts no second one', async () => {
    const { read, reader } = setup(800);
    reader.request();
    const pulled = reader.now();
    await vi.advanceTimersByTimeAsync(800);
    await pulled;
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a read that throws frees the slot: the next event reads', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const reader = createBurstReader(read);
    reader.request();
    await vi.advanceTimersByTimeAsync(600);
    reader.request();
    expect(read).toHaveBeenCalledTimes(2);
  });

  describe('while the screen is not the focused one (A4)', () => {
    it('events read nothing; one read when the screen is focused again', async () => {
      const { read, reader } = setup();
      reader.setActive(false);
      for (let i = 0; i < 50; i++) reader.request();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(read).not.toHaveBeenCalled();
      reader.setActive(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('leaving during a burst stops the reads that were owed: the trailing timer is dropped, the change is remembered', async () => {
      const { read, reader } = setup();
      reader.request();
      reader.request();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      reader.setActive(false);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(1);
      reader.setActive(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('leaving while a read is out: nothing starts after it ends, and an event during it is read on return', async () => {
      const { read, reader } = setup(800);
      reader.request();
      reader.request();
      reader.setActive(false);
      reader.request();
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(1);
      reader.setActive(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('returning with nothing changed reads nothing', async () => {
      const { read, reader } = setup();
      reader.request();
      await vi.advanceTimersByTimeAsync(1000);
      reader.setActive(false);
      reader.setActive(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('returning inside the window of the last read waits out the window, once', async () => {
      const { read, reader } = setup();
      reader.request();
      await vi.advanceTimersByTimeAsync(100);
      reader.setActive(false);
      reader.request();
      reader.setActive(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(400);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('a pull reads at once even while not focused', async () => {
      const { read, reader } = setup();
      reader.setActive(false);
      await reader.now();
      expect(read).toHaveBeenCalledTimes(1);
    });
  });
});
