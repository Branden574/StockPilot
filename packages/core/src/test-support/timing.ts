/**
 * Test support: how a test measures that a function's time grows with the
 * length of its input without being fooled by a busy machine. Used by the
 * time tests (policy-text.time.test.ts, request-scrub.test.ts); no code of the
 * app imports it. The method is described in the header of
 * policies/policy-text.time.test.ts.
 */

/** A sample is a run of calls that lasts this many milliseconds or more. */
export const SAMPLE_MS = 0.5;
/** Samples taken at each size in a round (each size keeps its lowest). */
export const SAMPLES = 3;
/** Rounds of samples at most, while the growth exponent is not under EXPONENT_MAX. */
export const ROUNDS = 4;
/** Linear is 1 and quadratic is 2; this is under what a quadratic can reach. */
export const EXPONENT_MAX = 1.5;

const cpuMs = () => {
  const used = process.cpuUsage();
  return (used.user + used.system) / 1000;
};

/** The time of one call of `fn` on `text`, from a run of `calls` calls. */
export function perCall(fn: (s: string) => unknown, text: string, calls: number): number {
  const cpu0 = cpuMs();
  const wall0 = performance.now();
  for (let i = 0; i < calls; i += 1) fn(text);
  const wall = performance.now() - wall0;
  const cpu = cpuMs() - cpu0;
  // A CPU clock that only moves at scheduler ticks can read 0 for a short run. A 0 says nothing,
  // so the wall time stands then; it is never under the real time, so no slow function passes by it.
  return (cpu > 0 ? Math.min(wall, cpu) : wall) / calls;
}

/** How many calls of `fn` on `text` last SAMPLE_MS or more (the doubling warms it up too). */
export function callsFor(fn: (s: string) => unknown, text: string): number {
  fn(text);
  let calls = 1;
  while (calls < 1 << 16 && perCall(fn, text, calls) * calls < SAMPLE_MS) calls *= 2;
  return calls;
}

/** The least-squares slope of log(time) on log(size). */
export function growthExponent(sizes: readonly number[], times: readonly number[]): number {
  const xs = sizes.map(Math.log);
  const ys = times.map((t) => Math.log(Math.max(t, 1e-9)));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => {
    num += (x - mx) * (ys[i]! - my);
    den += (x - mx) ** 2;
  });
  return num / den;
}

/**
 * The lowest time of one call at each size, and the growth exponent. `texts[i]`
 * is the input of length `sizes[i]`. Rounds stop when the exponent is under
 * EXPONENT_MAX, or when the largest size is at or over `ceilingMs` (the test
 * fails then whatever the exponent; more rounds would only take longer).
 */
export function measureGrowth(
  fn: (s: string) => unknown,
  texts: readonly string[],
  sizes: readonly number[],
  ceilingMs: number,
): { times: number[]; exponent: number } {
  const calls = texts.map((text) => callsFor(fn, text));
  const times = texts.map(() => Infinity);
  let exponent = Infinity;
  for (let round = 0; round < ROUNDS && exponent >= EXPONENT_MAX; round += 1) {
    for (let s = 0; s < SAMPLES; s += 1) {
      texts.forEach((text, i) => {
        times[i] = Math.min(times[i]!, perCall(fn, text, calls[i]!));
      });
    }
    exponent = growthExponent(sizes, times);
    if (times.at(-1)! >= ceilingMs) break;
  }
  return { times, exponent };
}
