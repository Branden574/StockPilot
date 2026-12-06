import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { lockupReveal } from './cold-launch-reveal';

/**
 * B152 (1): on every cold launch the last letter of "StockPilot" showed alone
 * at the right end of the lockup for about four frames, before the curtain
 * slid over it and the beam revealed the name from the left (the 11-14 cold
 * launch recording, frames 80 to 84). The curtain was exactly as wide as the
 * lockup and started at the beam's edge, (lockW - span) / 2, which is left of
 * the lockup whenever the sweep is wider than the lockup (a phone: a 225pt
 * sweep, a narrower lockup; an iPad: a 578pt sweep). Its right end then
 * stopped (span - lockW) / 2 short of the lockup's right end, and that strip
 * was drawn uncovered until the curtain moved on.
 */

/** The curtain's covered span at sweep progress t (0..1). */
function curtainAt(lockW: number, span: number, t: number): [number, number] {
  const r = lockupReveal(lockW, span);
  const x = r.from + (r.to - r.from) * t;
  return [x, x + r.width];
}

// Lockup widths around the real one (56pt mark + 14pt gap + the word at
// 34pt), against the sweep of a 402pt phone (0.56 of the width), an iPad Pro
// 13-inch in portrait (capped at 700pt) and in landscape, and an SE.
const SPANS = [375 * 0.56, 402 * 0.56, 440 * 0.56, Math.min(1032 * 0.56, 700), 700];
const LOCKS = [180, 200, 215, 224, 240, 300];
const STEPS = Array.from({ length: 101 }, (_, i) => i / 100);

describe('lockupReveal', () => {
  it('the curtain rides the beam: its left edge is the beam edge, in the lockup x', () => {
    for (const span of SPANS) {
      for (const lockW of LOCKS) {
        const r = lockupReveal(lockW, span);
        expect(r.from).toBeCloseTo((lockW - span) / 2, 9);
        expect(r.to).toBeCloseTo((lockW + span) / 2, 9);
      }
    }
  });

  it('nothing right of the beam edge is ever uncovered, whatever the sweep and lockup widths', () => {
    for (const span of SPANS) {
      for (const lockW of LOCKS) {
        for (const t of STEPS) {
          const [left, right] = curtainAt(lockW, span, t);
          // Covered from the beam edge (or the lockup's left edge) to the
          // lockup's right end, as long as the edge has not passed it.
          if (left < lockW)
            expect(right, `lockW ${lockW} span ${span} t ${t}`).toBeGreaterThanOrEqual(lockW);
        }
      }
    }
  });

  it('a lockup wider than the sweep keeps the curtain it had (its own width)', () => {
    expect(lockupReveal(260, 225).width).toBe(260);
  });
});

describe('the splash draws the curtain from lockupReveal', () => {
  const src = readFileSync(path.resolve(__dirname, '../components/cold-launch-splash.tsx'), 'utf8')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');

  it('takes the curtain width and its sweep from the one geometry', () => {
    expect(src).toContain('const reveal = lockupReveal(lockW, span);');
    expect(src).toContain('outputRange: [reveal.from, reveal.to],');
    expect(src).toContain('style={[styles.curtain, { width: reveal.width }, curtainStyle]}');
    expect(src).not.toContain('{ width: lockW }');
  });
});
