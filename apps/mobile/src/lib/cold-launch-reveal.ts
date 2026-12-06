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
 * The curtain was exactly `lockW` wide. Whenever the sweep is wider than the
 * lockup (every phone and iPad: the sweep is 0.56 of the screen), `from` is
 * left of the lockup and a curtain of the lockup's width stopped
 * (span - lockW) / 2 short of its right end: the last letter showed alone for
 * the first frames of the sweep (docket B152). It is now wide enough to reach
 * the lockup's right end from its first position, lockW - from; the lockup
 * clips it (overflow hidden), so the extra width is never drawn. A lockup
 * wider than the sweep keeps a curtain of its own width, as before.
 */
export function lockupReveal(lockW: number, span: number): LockupReveal {
  const from = (lockW - span) / 2;
  const to = span + from;
  return { from, to, width: Math.max(lockW, lockW - from) };
}
