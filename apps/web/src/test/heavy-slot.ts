import { HEAVY_MAX_WAITING, inHeavySlot } from '@/lib/image-decode';

/**
 * Runs `work` while the picture decoder's one-at-a-time slot is taken and its
 * queue is full, so any heavy decode in `work` is refused at once with
 * DecodeBusy (a light decode still runs). The slot and the queue are freed
 * afterwards, whatever `work` did.
 */
export async function whileHeavySlotFull<T>(work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = inHeavySlot(() => held);
  const waiting = Array.from({ length: HEAVY_MAX_WAITING }, () => inHeavySlot(async () => {}));
  try {
    return await work();
  } finally {
    release();
    await running;
    await Promise.all(waiting);
  }
}
