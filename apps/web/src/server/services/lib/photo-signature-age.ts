import 'server-only';

/**
 * F11-2: how long a cached photo address may be handed out.
 *
 * A photo map holds addresses signed for a fixed lifetime (the caller's own
 * constant: THUMB_SIGNED_URL_TTL_SEC on the web, ORDER_PHOTO_URL_TTL_SECONDS on
 * the phone). unstable_cache serves a stale entry once while it recomputes, so
 * after a long quiet spell a value can be much older than its 4 hour time to
 * live. Every cached value (a whole map or one piece of it) carries the time it
 * was signed; a value with less than one day of its signature left is not
 * served, and the reader builds the map for that visit instead.
 *
 * This file holds no lifetime: callers pass theirs, so there is one number per
 * surface and it is the one that signs.
 */
export const PHOTO_MIN_SIGNATURE_LEFT_SEC = 24 * 60 * 60;

/** True when a value signed at `signedAt` still has at least one day of `lifetimeSec` left. */
export function signatureHasTimeLeft(
  signedAt: string | null | undefined,
  lifetimeSec: number,
  nowMs: number = Date.now(),
): boolean {
  if (typeof signedAt !== 'string') return false;
  const at = Date.parse(signedAt);
  if (!Number.isFinite(at)) return false;
  return at + (lifetimeSec - PHOTO_MIN_SIGNATURE_LEFT_SEC) * 1000 >= nowMs;
}

/** The earliest of several signed times (ISO strings): a joined answer is as old as its oldest part. */
export function oldestSignedAt(times: readonly string[]): string {
  let oldest = times[0]!;
  for (const t of times) if (Date.parse(t) < Date.parse(oldest)) oldest = t;
  return oldest;
}

/**
 * F11-2: thrown by a PIECE's builder when some of its photos were signed and
 * some came back without an address (0 < failed, and not over the 10 % rule).
 * Throwing keeps unstable_cache from storing the piece for its 4 hour life as
 * if it were complete; the reader serves `value` for this visit and the next
 * visit builds the piece again. No retry inside a visit.
 */
export class PartialPhotoSign<T> extends Error {
  constructor(
    readonly value: T,
    readonly failed: number,
    readonly attempted: number,
  ) {
    super(`photo map piece signed partly (${failed} of ${attempted} addresses missing), not storing it`);
    this.name = 'PartialPhotoSign';
  }
}

export function isPartialPhotoSign<T = unknown>(err: unknown): err is PartialPhotoSign<T> {
  return err instanceof PartialPhotoSign;
}
