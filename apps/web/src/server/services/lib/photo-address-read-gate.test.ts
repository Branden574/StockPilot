import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PHOTO_ADDRESS_READ_HOLD_MS,
  PHOTO_ADDRESS_READS_IN_FLIGHT,
  photoAddressReadSlotState,
  withPhotoAddressReadSlot,
} from './photo-address-read-gate';

afterEach(() => {
  vi.useRealTimers();
});

const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));

describe('withPhotoAddressReadSlot', () => {
  it(`keeps at most ${PHOTO_ADDRESS_READS_IN_FLIGHT} reads in flight, reaches that many, and answers every one in order`, async () => {
    let inFlight = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 1000 }, (_, i) =>
        withPhotoAddressReadSlot(async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await tick();
          inFlight -= 1;
          return i;
        }),
      ),
    );
    expect(peak).toBe(PHOTO_ADDRESS_READS_IN_FLIGHT);
    expect(results).toEqual(Array.from({ length: 1000 }, (_, i) => i));
    expect(photoAddressReadSlotState()).toEqual({ inFlight: 0, waiting: 0 });
  });

  it('starts reads in the order they asked (first come, first served)', async () => {
    const started: number[] = [];
    await Promise.all(
      Array.from({ length: 300 }, (_, i) =>
        withPhotoAddressReadSlot(async () => {
          started.push(i);
          await tick();
        }),
      ),
    );
    expect(started).toEqual(Array.from({ length: 300 }, (_, i) => i));
  });

  it('shares one bound between callers that ask at the same time', async () => {
    let inFlight = 0;
    let peak = 0;
    const read = () =>
      withPhotoAddressReadSlot(async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await tick();
        inFlight -= 1;
      });
    const callers = [0, 1, 2].map(() => Promise.all(Array.from({ length: 400 }, read)));
    await Promise.all(callers);
    expect(peak).toBe(PHOTO_ADDRESS_READS_IN_FLIGHT);
  });

  it('releases the place when the read rejects, passes the error through, and the others finish', async () => {
    const runs = Array.from({ length: 400 }, (_, i) =>
      withPhotoAddressReadSlot(async () => {
        await tick();
        if (i % 3 === 0) throw new Error(`fail ${i}`);
        return i;
      }),
    );
    const settled = await Promise.allSettled(runs);
    expect(settled.filter((s) => s.status === 'rejected')).toHaveLength(134);
    expect((settled[0] as PromiseRejectedResult).reason.message).toBe('fail 0');
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(266);
    expect(photoAddressReadSlotState()).toEqual({ inFlight: 0, waiting: 0 });
  });

  it('releases the place when the function throws before returning a promise', async () => {
    await expect(
      withPhotoAddressReadSlot(() => {
        throw new Error('sync');
      }),
    ).rejects.toThrow('sync');
    expect(photoAddressReadSlotState()).toEqual({ inFlight: 0, waiting: 0 });
  });

  it('lets a stalled read go on, but gives its place to the next caller after the hold limit', async () => {
    vi.useFakeTimers();
    let release!: (v: string) => void;
    const stalled = Array.from({ length: PHOTO_ADDRESS_READS_IN_FLIGHT }, () =>
      withPhotoAddressReadSlot(
        () =>
          new Promise<string>((resolve) => {
            release = resolve;
          }),
      ),
    );
    let answered = false;
    const next = withPhotoAddressReadSlot(async () => 'next').then((v) => {
      answered = true;
      return v;
    });
    await vi.advanceTimersByTimeAsync(PHOTO_ADDRESS_READ_HOLD_MS - 1);
    expect(answered).toBe(false);
    expect(photoAddressReadSlotState().waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    await expect(next).resolves.toBe('next');
    // The stalled read was not cut: it still answers when it finishes.
    release('late');
    await expect(stalled[stalled.length - 1]).resolves.toBe('late');
    expect(photoAddressReadSlotState()).toEqual({ inFlight: 0, waiting: 0 });
  });
});
