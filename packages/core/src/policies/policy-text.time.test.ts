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
 * For each hostile shape and each function: one call at N and one at 2N
 * characters, in turn, SAMPLES times each, after a warm-up. The median call at
 * 2N (what a caller waits) is held to a hard ceiling. The ratio of the fastest
 * call at 2N to the fastest at N is held well under the 4 that a quadratic time
 * gives (linear is 2): a busy machine (the other test files, run in parallel)
 * can only make a call slower, and a longer call more often, so the fastest call
 * is the function's own cost; while the ratio is over the bound, up to ROUNDS
 * rounds of samples are added (a quadratic function is over it in every round).
 * N and 2N are both within the raw limits, so the writers do their whole work at
 * both sizes; the writers at the raw limit (100,000 code units) and every
 * function at 240,000 characters are held to a ceiling.
 */
const N = 15_000;
const SAMPLES = 15;
const ROUNDS = 3;
const RATIO_MAX = 3;
const RATIO_FLOOR_MS = 0.2;
const CEILING_MS = 150;
const BIG = 240_000;
const BIG_CEILING_MS = 300;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/** Times `fn` on `one` and `two` in turn: the median call of each, and the fastest at `two` over the fastest at `one`. */
function timePair(
  fn: (s: string) => unknown,
  one: string,
  two: string,
): { one: number; two: number; ratio: number } {
  fn(one);
  fn(two);
  fn(one);
  fn(two);
  const ones: number[] = [];
  const twos: number[] = [];
  const call = (s: string, into: number[]) => {
    const t0 = performance.now();
    fn(s);
    into.push(performance.now() - t0);
  };
  let ratio = Infinity;
  for (let round = 0; round < ROUNDS && ratio >= RATIO_MAX; round += 1) {
    for (let i = 0; i < SAMPLES; i += 1) {
      call(one, ones);
      call(two, twos);
    }
    ratio = Math.min(...twos) / Math.max(Math.min(...ones), 0.000001);
  }
  return { one: median(ones), two: median(twos), ratio };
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
      it(`${name}: ${shape}`, () => {
        const { one, two, ratio } = timePair(fn, make(N), make(2 * N));
        expect(two, `${name} took ${two.toFixed(2)} ms at ${2 * N}`).toBeLessThan(CEILING_MS);
        // Below a fifth of a millisecond a call is the collector's and the clock's; the ceiling decides.
        if (one >= RATIO_FLOOR_MS) {
          expect(
            ratio,
            `${name}: ${one.toFixed(3)} ms then ${two.toFixed(3)} ms (fastest calls: ratio ${ratio.toFixed(2)})`,
          ).toBeLessThan(RATIO_MAX);
        }
      });
    }
  }

  it(`every function answers each shape of ${BIG.toLocaleString('en')} characters within ${BIG_CEILING_MS} ms`, () => {
    const slow: string[] = [];
    for (const [shape, make] of SHAPES) {
      const text = make(BIG);
      for (const [name, fn] of FNS) {
        fn(text);
        const t0 = performance.now();
        fn(text);
        const ms = performance.now() - t0;
        if (ms >= BIG_CEILING_MS) slow.push(`${name}: ${shape}: ${ms.toFixed(0)} ms`);
      }
    }
    expect(slow).toEqual([]);
  });

  // Review round 3, S1: the raw limits were raised to 100,000 and 480 UTF-16
  // code units so that a decomposed text is normalised before the real limits
  // apply. At the raw limit the writers normalise the whole text; each shape,
  // as long as the raw limit allows, is held to the same ceiling.
  it(`the writers answer each shape at the raw limit (${POLICY_BODY_RAW_MAX.toLocaleString('en')} code units) within ${BIG_CEILING_MS} ms`, () => {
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
        const t0 = performance.now();
        fn(text);
        const ms = performance.now() - t0;
        if (ms >= BIG_CEILING_MS) slow.push(`${name}: ${shape}: ${ms.toFixed(0)} ms`);
      }
    }
    expect(slow).toEqual([]);
    // The writers did normalise at this size (the raw limit did not refuse every shape).
    expect(normalised).toBeGreaterThan(10);
  });

  it('a body of 1,000,000 spaces then a letter is parsed in well under a second, and refused before normalising', () => {
    const big = ' '.repeat(999_999) + 'x';
    const t0 = performance.now();
    expect(normalizePolicyBody(big)).toBe(big);
    expect(preparePolicyBody(big).problem).toBe('too_long');
    expect(parsePolicyText(big)).toEqual([{ kind: 'paragraph', lines: [big] }]);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
