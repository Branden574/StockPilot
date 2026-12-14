import { timingSafeEqual } from 'node:crypto';

/**
 * Constant-time string compare: a plain `===` stops at the first differing
 * byte, and timingSafeEqual compares every byte. A value of another length is
 * not equal (timingSafeEqual itself refuses different lengths).
 */
export function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
