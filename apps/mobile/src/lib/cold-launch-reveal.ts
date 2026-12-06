/**
 * The cold-launch splash's reveal (components/cold-launch-splash.tsx), in the
 * lockup's own x (0 is the lockup's left edge, `lockW` its right).
 *
 * The beam's leading edge sweeps `span` points centred on the screen, and the
 * lockup is centred too, so in the lockup's x the edge runs from
 * (lockW - span) / 2 to (lockW + span) / 2. React Native has no clip-path, so
 * the part of the lockup the edge has not reached yet is covered by an ink
 * curtain whose left edge rides the beam's edge (translateX from `from` to
 * `to`).
 */
export interface LockupReveal {
  /** The curtain's left edge (its translateX) when the sweep starts. */
  from: number;
  /** The curtain's left edge when the sweep ends. */
  to: number;
  /** The curtain's width. */
  width: number;
}

/**
 * The curtain was exactly `lockW` wide. With the sweep wider than the lockup,
 * `from` is left of the lockup and a curtain of the lockup's width stopped
 * (span - lockW) / 2 short of its right end: the last letter showed alone for
 * the first frames of the sweep (docket B152). It is now wide enough to reach
 * the lockup's right end from its first position, lockW - from; the lockup
 * clips it (overflow hidden), so the extra width is never drawn. The sweep is
 * never narrower than the lockup (sweepSpan), so `from` is never right of the
 * lockup's left edge and `to` is never left of its right end.
 */
export function lockupReveal(lockW: number, span: number): LockupReveal {
  const from = (lockW - span) / 2;
  const to = span + from;
  return { from, to, width: Math.max(lockW, lockW - from) };
}

/**
 * The beam's sweep: the design's 0.56 of the screen, at most 700pt, but never
 * narrower than the measured lockup. The word follows the text size (it has
 * no font-scale cap), so at a larger text size, on a narrow phone, or with the
 * system font after the font gate, the lockup can be wider than 0.56 of the
 * screen. A sweep narrower than the lockup stopped the curtain at
 * (lockW + span) / 2 and left the right end of the name covered through the
 * fade, and drew the left strip before the beam reached it (review round 1 of
 * #772). Widening the sweep to the lockup keeps the beam and the reveal on the
 * same edge and uncovers the whole name by the end.
 */
export function sweepSpan(vw: number, lockW: number): number {
  return Math.max(Math.min(vw * 0.56, 700), lockW);
}
