import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { lockupReveal, sweepSpan } from './cold-launch-reveal';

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

  it('a lockup as wide as the sweep gets a curtain of its own width that ends at its right end', () => {
    const r = lockupReveal(260, 260);
    expect(r.width).toBe(260);
    expect(r.to).toBe(260);
  });
});

/**
 * Review round 1 of #772 (should-fix 1): the word has no font-scale cap, so
 * with a larger text size the lockup grows past the sweep (0.56 of the
 * screen, at most 700pt). The curtain then stopped at (lockW + span) / 2 and
 * the right end of the name stayed covered through the fade. The sweep must
 * always reach the whole measured lockup.
 */
describe('sweepSpan: the sweep always covers the whole measured name', () => {
  // The lockup: the 56pt mark, the 14pt gap and "StockPilot" (about 142pt at
  // 34pt in Inter Tight Medium, -0.85 letter spacing) scaled by the text size.
  const lockAt = (fontScale: number) => 56 + 14 + 142 * fontScale;
  // Screen widths from a 320pt phone to a 1366pt iPad in landscape.
  const WIDTHS = [320, 375, 390, 402, 430, 440, 744, 820, 1024, 1032, 1194, 1366];
  // iOS text sizes: the default (1), the three larger standard steps and the
  // five accessibility sizes up to the largest (AX5, about 3.12), and a
  // margin past it.
  const SCALES = [1, 1.12, 1.24, 1.35, 1.65, 1.94, 2.35, 2.76, 3.12, 3.5];

  it('is the design sweep (0.56 of the screen, at most 700pt) when the name fits inside it', () => {
    expect(sweepSpan(402, 212)).toBeCloseTo(402 * 0.56, 9);
    expect(sweepSpan(1366, 212)).toBe(700);
  });

  it('at the end of the sweep the whole name is uncovered, at every width and text size', () => {
    for (const vw of WIDTHS) {
      for (const s of SCALES) {
        // As laid out unbounded, and as the row would be held to the screen.
        for (const lockW of [lockAt(s), Math.min(lockAt(s), vw)]) {
          const r = lockupReveal(lockW, sweepSpan(vw, lockW));
          const [left] = curtainAt(lockW, sweepSpan(vw, lockW), 1);
          expect(left, `vw ${vw} scale ${s} lockW ${lockW}`).toBeGreaterThanOrEqual(lockW - 1e-9);
          expect(r.to).toBeGreaterThanOrEqual(lockW - 1e-9);
        }
      }
    }
  });

  it('and the curtain still starts over the whole name (nothing shows before the beam)', () => {
    for (const vw of WIDTHS) {
      for (const s of SCALES) {
        const lockW = lockAt(s);
        const [left, right] = curtainAt(lockW, sweepSpan(vw, lockW), 0);
        // (1e-9: floating point, where the sweep is exactly the lockup.)
        expect(left, `vw ${vw} scale ${s}`).toBeLessThanOrEqual(1e-9);
        expect(right, `vw ${vw} scale ${s}`).toBeGreaterThanOrEqual(lockW - 1e-9);
      }
    }
  });
});

describe('the splash draws the curtain from lockupReveal', () => {
  const src = readFileSync(path.resolve(__dirname, '../components/cold-launch-splash.tsx'), 'utf8')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');

  it('takes the curtain width and its sweep from the one geometry', () => {
    expect(src).toContain('const span = sweepSpan(vw, lockW);');
    expect(src).not.toContain('Math.min(vw * 0.56, 700)');
    expect(src).toContain('const reveal = lockupReveal(lockW, span);');
    expect(src).toContain('outputRange: [reveal.from, reveal.to],');
    expect(src).toContain('style={[styles.curtain, { width: reveal.width }, curtainStyle]}');
    expect(src).not.toContain('{ width: lockW }');
  });
});
