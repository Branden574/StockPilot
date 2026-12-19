import 'server-only';

/**
 * A cap on photo address reads in flight from one server instance.
 *
 * A photo's address is kept stable by one data cache entry per photo path
 * (signItemImageMaster in ../item-images.ts). ItemImagesService.signedUrls used
 * to start a read of every entry of its list at once, so one large workspace
 * (two paths per photo, thousands of photos) asked the cache for over a thousand
 * entries in the same moment. Each read in flight holds one open file on the
 * local file cache and, on a hosted cache, one connection; on the measured
 * build, with the process limit at 1,024, one catalog warm-up reached the limit
 * on every run and logged thousands of "too many open files" lines.
 *
 * Only the read waits for a place; what is read, stored and answered is
 * unchanged, so every path keeps the same address (same key, same entry). The
 * cap is per instance and shared by every call and request it serves, which is
 * the point: it bounds what one instance asks of the cache at once, not what
 * one call asks.
 *
 * 64: measured on a local production build with the process limit at 1,024
 * (one catalog warm-up, made-up data). 32, 64 and 128 all ended the "too many
 * open files" lines (none against about 5,000 per run before) and kept every
 * photo answered. The peak of open descriptors was about 108 (32), 172 (64) and
 * 298 (128) including the 21 an idle server holds and the 19 sockets to the
 * database; page sized warm reads (50 and 500 paths) were within run-to-run
 * noise of the unbounded code at all three. 64 is the middle: a sixth of the
 * limit at its peak, and half the rounds a large list needs that 32 would.
 */
export const PHOTO_ADDRESS_READS_IN_FLIGHT = 64;

/**
 * The longest one read may hold a place. A read that waits on a stalled cache
 * or a stalled signing call would otherwise keep its place, and 64 of them
 * would stop every other photo read on the instance. After this long the place
 * goes to the next caller; the read itself is NOT cut or failed (nothing about
 * its answer changes), it just no longer counts against the cap. Set above the
 * longest legitimate read: a miss waits for the batched signing call (up to
 * STORAGE_SIGN_TIMEOUT_MS, 10 s) and, if the batch missed it, for one single
 * signing call (another 10 s).
 */
export const PHOTO_ADDRESS_READ_HOLD_MS = 30_000;

let inFlight = 0;
const waiting: Array<() => void> = [];

function release(): void {
  const next = waiting.shift();
  if (next) {
    // Hand the place straight to the next caller; inFlight stays the same.
    next();
    return;
  }
  inFlight -= 1;
}

/**
 * Run `fn` once a place is free. The place is given back when `fn` settles,
 * whether it resolves, rejects or throws before returning, or after
 * PHOTO_ADDRESS_READ_HOLD_MS, whichever comes first; the result or error of
 * `fn` passes through untouched. Places are handed out in the order they were
 * asked for. Never hold a place while waiting for another one (no nested calls).
 */
export async function withPhotoAddressReadSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight < PHOTO_ADDRESS_READS_IN_FLIGHT) {
    inFlight += 1;
  } else {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  let held = true;
  const giveBack = () => {
    if (!held) return;
    held = false;
    release();
  };
  const timer = setTimeout(giveBack, PHOTO_ADDRESS_READ_HOLD_MS);
  try {
    return await fn();
  } finally {
    clearTimeout(timer);
    giveBack();
  }
}

/** Test hook: reads currently holding a place, and callers waiting for one. */
export function photoAddressReadSlotState(): { inFlight: number; waiting: number } {
  return { inFlight, waiting: waiting.length };
}
