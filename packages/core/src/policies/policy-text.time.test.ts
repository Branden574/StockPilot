import { describe, expect, it } from 'vitest';

import { policyBodyHasStarterNote } from './policy-copy';
import { policyTextHash, utf8Bytes } from './policy-hash';
import {
  POLICY_BODY_RAW_MAX,
  POLICY_TITLE_RAW_MAX,
  findForbiddenPolicyCharacter,
  findPolicyMarkRun,
  normalizePolicyBody,
  normalizePolicyTitle,
  parsePolicyText,
  policyBlocksToText,
  policyBodyProblem,
  policyLineCount,
  policyTextLength,
  policyTitleProblem,
  preparePolicyBody,
  preparePolicyTitle,
} from './policy-text';

/**
 * Every exported function a stored or posted text goes through runs in time
 * linear in the text's length, on any input: a body the database accepts, or
 * one written around the website's check, must not hold the website's server
 * or a phone's JavaScript thread. Review 2026-11-24, M1: trimming line ends
 * with / +$/ took 325 ms for 29,999 spaces then "x". Review 2026-11-27, M2:
 * Unicode normalisation of a run of combining marks out of order took 651 ms
 * at 30,000 characters and 41.6 s at 240,000.
 *
 * HOW IT IS MEASURED. For each hostile shape and each function, the shape is
 * made at each of SIZES: 32 times from the smallest to the largest, all within
 * the raw limits, so the writers do their whole work at every size.
 *   - A sample is a run of calls on one size that lasts SAMPLE_MS or more,
 *     divided by the number of calls: every sample, short text or long, is
 *     about as long as the others, so a busy machine has the same chance to
 *     disturb each, and the garbage collector's work is shared out over calls.
 *   - A sample's time is the smaller of the wall clock and this process's CPU
 *     time (process.cpuUsage). Each is at least the time this thread spent: the
 *     wall clock grows only while the thread waits for a turn, the process's
 *     CPU time only with other threads of this process (the collector's
 *     helpers). process.threadCpuUsage is not used: on Linux it moves only at
 *     the scheduler's tick (1 to 4 ms), so most short samples read 0.
 *   - The sizes take turns, SAMPLES samples each, and each size keeps its
 *     lowest: a slow spell can only make a sample slower.
 *   - The growth exponent is the least-squares slope of log(time) on
 *     log(length): 1 for linear time, 2 for quadratic. It must be under
 *     EXPONENT_MAX; while it is not, up to ROUNDS rounds of samples are added
 *     (a quadratic function is over it in every round).
 *   - One call at the largest size is held to a ceiling.
 * Measured where this was written (Node 24, a Mac and a 2-CPU Linux container,
 * quiet and with three busy loops beside it): every function and shape 1.17 or
 * less; a deliberately quadratic version of one of these functions 1.68 to 2.11.
 * Every function is also held to a ceiling at 240,000 characters.
 *
 * It replaced a ratio of the fastest single call at 30,000 to the fastest at
 * 15,000 characters (wall clock, held under 3: linear 2, quadratic 4), which
 * failed on CI's runners at 3.0 to 4.7 for functions that are linear: a call of
 * a third of a millisecond is disturbed by chance, one size more often than the
 * other, and a step in the cost per character between the two sizes (once the
 * UTF-8 writer's, see policy-hash.ts) moved the ratio as much as a square would.
 */
const SIZES = [900, 3_600, 14_400, 28_800];
const SAMPLE_MS = 0.5;
const SAMPLES = 3;
const ROUNDS = 4;
const EXPONENT_MAX = 1.5;
const CEILING_MS = 150;
const BIG = 240_000;
const BIG_CEILING_MS = 300;
const TEST_TIMEOUT_MS = 60_000;

const cpuMs = () => {
  const used = process.cpuUsage();
  return (used.user + used.system) / 1000;
};

/** The time of one call of `fn` on `text`, from a run of `calls` calls (see the header). */
function perCall(fn: (s: string) => unknown, text: string, calls: number): number {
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
function callsFor(fn: (s: string) => unknown, text: string): number {
  fn(text);
  let calls = 1;
  while (calls < 1 << 16 && perCall(fn, text, calls) * calls < SAMPLE_MS) calls *= 2;
  return calls;
}

/** The least-squares slope of log(time) on log(size). */
function growthExponent(sizes: readonly number[], times: readonly number[]): number {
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

/** The lowest time of one call at each size, and the growth exponent (see the header). */
function measureGrowth(
  fn: (s: string) => unknown,
  texts: readonly string[],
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
    exponent = growthExponent(SIZES, times);
    // Past the ceiling the test fails whatever the exponent; more rounds would only take longer.
    if (times.at(-1)! >= CEILING_MS) break;
  }
  return { times, exponent };
}

/** `s` repeated to about `n` code points. */
const fill = (s: string, n: number) => s.repeat(Math.max(1, Math.floor(n / [...s].length)));

const ACUTE = '\u0301'; // class 230
const GRAVE_BELOW = '\u0316'; // class 220
const KA = '\u0F40';
const II = '\u0F73'; // Tibetan vowel sign II: two marks (classes 129, 130) in normal form

const SHAPES: ReadonlyArray<[string, (n: number) => string]> = [
  ['spaces then a letter', (n) => ' '.repeat(n - 1) + 'x'],
  ['tabs then a letter', (n) => '\t'.repeat(n - 1) + 'x'],
  ['space and line feed in turn, then a letter', (n) => ' \n'.repeat(n / 2 - 1) + 'xy'],
  ['line feeds then a letter', (n) => '\n'.repeat(n - 1) + 'x'],
  ['a letter then line feeds', (n) => 'x' + '\n'.repeat(n - 1)],
  ['line feed pairs between letters', (n) => fill('x\n\n', n)],
  ['carriage returns then a letter', (n) => '\r'.repeat(n - 1) + 'x'],
  ['spaces, a line feed, a letter, in turn', (n) => fill('   \nx', n)],
  ['hashes and dashes', (n) => fill('# - ', n)],
  // Combining marks (M2), in canonical order and out of it.
  ['one mark (230) after a letter, in order', (n) => 'x' + ACUTE.repeat(n - 1)],
  ['marks 230 and 220 in turn, out of order', (n) => 'x' + fill(ACUTE + GRAVE_BELOW, n - 1)],
  [
    'marks 230 then 220, out of order',
    (n) => 'x' + ACUTE.repeat(n / 2) + GRAVE_BELOW.repeat(n / 2 - 1),
  ],
  [
    'marks 220 then 230, in order',
    (n) => 'x' + GRAVE_BELOW.repeat(n / 2) + ACUTE.repeat(n / 2 - 1),
  ],
  ['Tibetan II, out of order once decomposed', (n) => KA + II.repeat(n - 1)],
  ['Greek dialytika tonos (U+0344)', (n) => 'x' + '\u0344'.repeat(n - 1)],
  [
    'Ol Onal 230 then 220 (the stored body of the review)',
    (n) => 'x' + '\u{1E5EE}'.repeat(n / 2) + '\u{1E5EF}'.repeat(n / 2 - 1),
  ],
  ['code points unassigned in Unicode 17.0', (n) => 'x' + '\u0378'.repeat(n - 1)],
  [
    'runs of 30 marks out of order between letters',
    (n) => fill('x' + (ACUTE + GRAVE_BELOW).repeat(15), n),
  ],
  [
    'runs of 30 marks in order between letters',
    (n) => fill('x' + GRAVE_BELOW.repeat(15) + ACUTE.repeat(15), n),
  ],
  ['runs of 15 Tibetan II (30 marks once decomposed)', (n) => fill(KA + II.repeat(15), n)],
  ['runs of 30 Tibetan II (60 marks once decomposed)', (n) => fill(KA + II.repeat(30), n)],
  ['decomposed accents that compose', (n) => fill('e' + ACUTE, n)],
  ['Hangul jamo that compose', (n) => fill('\u1100\u1161\u11A8', n)],
  ['ideographs', (n) => '\u4E2D'.repeat(n)],
];

const FNS: ReadonlyArray<[string, (s: string) => unknown]> = [
  ['normalizePolicyBody', normalizePolicyBody],
  ['normalizePolicyTitle', normalizePolicyTitle],
  ['policyBodyProblem', policyBodyProblem],
  ['policyTitleProblem', policyTitleProblem],
  ['preparePolicyBody', preparePolicyBody],
  ['preparePolicyTitle', preparePolicyTitle],
  ['parsePolicyText', parsePolicyText],
  ['policyBlocksToText of the parse', (s) => policyBlocksToText(parsePolicyText(s))],
  ['findForbiddenPolicyCharacter', findForbiddenPolicyCharacter],
  ['findPolicyMarkRun', findPolicyMarkRun],
  ['policyTextLength', policyTextLength],
  ['policyLineCount', policyLineCount],
  ['policyTextHash', (s) => policyTextHash('Title', s)],
  ['utf8Bytes', utf8Bytes],
  ['policyBodyHasStarterNote', policyBodyHasStarterNote],
];

describe('the text functions run in linear time', () => {
  for (const [shape, make] of SHAPES) {
    for (const [name, fn] of FNS) {
      it(
        `${name}: ${shape}`,
        () => {
          const { times, exponent } = measureGrowth(
            fn,
            SIZES.map((n) => make(n)),
          );
          const each = SIZES.map((n, i) => `${n}: ${times[i]!.toFixed(4)} ms`).join(', ');
          expect(
            exponent,
            `${name}: growth exponent ${exponent.toFixed(2)} (${each})`,
          ).toBeLessThan(EXPONENT_MAX);
          expect(times.at(-1)!, `${name}: one call at ${SIZES.at(-1)} (${each})`).toBeLessThan(
            CEILING_MS,
          );
        },
        TEST_TIMEOUT_MS,
      );
    }
  }

  it(
    `every function answers each shape of ${BIG.toLocaleString('en')} characters within ${BIG_CEILING_MS} ms`,
    () => {
      const slow: string[] = [];
      for (const [shape, make] of SHAPES) {
        const text = make(BIG);
        for (const [name, fn] of FNS) {
          fn(text);
          const ms = Math.min(perCall(fn, text, 1), perCall(fn, text, 1));
          if (ms >= BIG_CEILING_MS) slow.push(`${name}: ${shape}: ${ms.toFixed(0)} ms`);
        }
      }
      expect(slow).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  // Review round 3, S1: the raw limits were raised to 100,000 and 480 UTF-16
  // code units so that a decomposed text is normalised before the real limits
  // apply. At the raw limit the writers normalise the whole text; each shape,
  // as long as the raw limit allows, is held to the same ceiling.
  it(
    `the writers answer each shape at the raw limit (${POLICY_BODY_RAW_MAX.toLocaleString('en')} code units) within ${BIG_CEILING_MS} ms`,
    () => {
      const atLimit = (make: (n: number) => string, max: number): string => {
        for (let n = max; n >= 2; n = Math.floor(n / 2)) {
          const text = make(n);
          if (text.length <= max) return text;
        }
        return make(2);
      };
      const writers: ReadonlyArray<[string, (s: string) => unknown, number]> = [
        ['normalizePolicyBody', normalizePolicyBody, POLICY_BODY_RAW_MAX],
        ['preparePolicyBody', preparePolicyBody, POLICY_BODY_RAW_MAX],
        ['parsePolicyText', parsePolicyText, POLICY_BODY_RAW_MAX],
        ['normalizePolicyTitle', normalizePolicyTitle, POLICY_TITLE_RAW_MAX],
        ['preparePolicyTitle', preparePolicyTitle, POLICY_TITLE_RAW_MAX],
      ];
      const slow: string[] = [];
      let normalised = 0;
      for (const [shape, make] of SHAPES) {
        for (const [name, fn, max] of writers) {
          const text = atLimit(make, max);
          if (text.length > max / 2 && normalizePolicyBody(text) !== text) normalised += 1;
          fn(text);
          const ms = Math.min(perCall(fn, text, 1), perCall(fn, text, 1));
          if (ms >= BIG_CEILING_MS) slow.push(`${name}: ${shape}: ${ms.toFixed(0)} ms`);
        }
      }
      expect(slow).toEqual([]);
      // The writers did normalise at this size (the raw limit did not refuse every shape).
      expect(normalised).toBeGreaterThan(10);
    },
    TEST_TIMEOUT_MS,
  );

  it('a body of 1,000,000 spaces then a letter is parsed in well under a second, and refused before normalising', () => {
    const big = ' '.repeat(999_999) + 'x';
    const t0 = performance.now();
    expect(normalizePolicyBody(big)).toBe(big);
    expect(preparePolicyBody(big).problem).toBe('too_long');
    expect(parsePolicyText(big)).toEqual([{ kind: 'paragraph', lines: [big] }]);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
