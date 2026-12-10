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

/**
 * One stamp per clock, for an in-memory "at most once per interval" guard
 * that must survive BOTH a change of the phone's clock and the phone's sleep
 * (N80). The monotonic clock stops while the phone sleeps (React Native reads
 * mach_absolute_time on iOS), so on its own it would hold an ask back after a
 * wake; the wall clock moves with a clock setting, so on its own it would hold
 * every ask back after a set back.
 */
export interface IntervalStamp {
  mono: number;
  wall: number;
}

/** Stamp both clocks. `now` (tests) is used for both. */
export function stampNow(now?: number): IntervalStamp {
  return { mono: now ?? monotonicNow(), wall: now ?? Date.now() };
}

/**
 * Has `intervalMs` passed since `stamp`? Yes when EITHER clock says so, or
 * when the wall stamp is in the future (the clock was set back). A clock
 * change can let one ask through early; the new stamp then holds the interval
 * again.
 */
export function stampIntervalPassed(stamp: IntervalStamp, intervalMs: number, now?: number): boolean {
  const mono = now ?? monotonicNow();
  const wall = now ?? Date.now();
  return mono - stamp.mono >= intervalMs || wall - stamp.wall >= intervalMs || stamp.wall > wall;
}
