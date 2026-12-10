/**
 * A clock that only goes forward, in milliseconds, for waits that a change of
 * the phone's clock must not shorten or reopen: the account check's interval,
 * the intervals between reads the queue and the routes ask for (N62), and the
 * ten minutes between two membership answers that may park queued work
 * (set-up-inputs.ts).
 *
 * `performance.now()` (Hermes and Node both have it) counts from an origin
 * of its own and is not moved by a change of the wall clock. Where it is
 * missing, the wall clock is read but never allowed to go back: a clock set
 * back reads as no time passing. Its values mean nothing on their own; only
 * the difference of two readings in the same app run does.
 *
 * A LEAF: no imports.
 */

let override: (() => number) | null = null;
let lastWall = -Infinity;

export function monotonicNow(): number {
  if (override) return override();
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  if (perf && typeof perf.now === 'function') return perf.now();
  lastWall = Math.max(lastWall, Date.now());
  return lastWall;
}

/** Tests only: read `clock` instead (null: the real clock again). */
export function setMonotonicClockForTests(clock: (() => number) | null): void {
  override = clock;
  lastWall = -Infinity;
}
