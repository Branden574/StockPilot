/** Pure helpers for the maintenance photo viewer: index bounds and spoken labels. */

/** Keep an index inside a set of `count` photos (0 when the set is empty). */
export function clampPhotoIndex(index: number, count: number): number {
  if (!Number.isFinite(index) || count <= 0) return 0;
  return Math.min(Math.max(Math.trunc(index), 0), count - 1);
}

/** The index one step on, or null at either end (no wrap-around). */
export function stepPhotoIndex(index: number, count: number, step: 1 | -1): number | null {
  const next = index + step;
  return next < 0 || next >= count ? null : next;
}

/** "Open photo 2 of 3 larger" / "Open resolution proof photo 2 of 3 larger". */
export function openPhotoLabel(position: number, count: number, kind: 'request' | 'resolution'): string {
  const noun = kind === 'resolution' ? 'resolution proof photo' : 'photo';
  return count > 1
    ? `Open ${noun} ${position} of ${count} larger`
    : `Open ${noun} larger`;
}

/** "Photo 2 of 3", or "Resolution proof photo 2 of 3". */
export function viewerCaption(position: number, count: number, kind: 'request' | 'resolution'): string {
  const noun = kind === 'resolution' ? 'Resolution proof photo' : 'Photo';
  return count > 1 ? `${noun} ${position} of ${count}` : noun;
}
