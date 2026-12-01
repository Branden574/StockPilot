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

/** "2 of 3", or null for a set of one: the position, shown first and on its own line. */
export function viewerPosition(position: number, count: number): string | null {
  return count > 1 ? `${position} of ${count}` : null;
}

/** "Photo" / "Resolution proof photo": the visible name under the position. */
export function viewerNoun(kind: 'request' | 'resolution'): string {
  return kind === 'resolution' ? 'Resolution proof photo' : 'Photo';
}

/** How long the large photo may stay unloaded before the viewer says so. */
export const PHOTO_LOAD_TIMEOUT_MS = 15000;

export const PHOTO_FAILED_MESSAGE =
  'This photo could not be loaded. Close it and reopen the request to refresh the link.';

/**
 * Load state of the one large photo on screen. `attempt` bumps on Try again so
 * the image remounts and asks again. A refused or stalled connection does not
 * always reach the image's onError, so a timer drives `onPhotoTimedOut` too.
 */
export type PhotoLoadState = {
  status: 'loading' | 'loaded' | 'failed';
  reason: 'error' | 'timeout' | null;
  attempt: number;
};

export const initialPhotoLoad: PhotoLoadState = { status: 'loading', reason: null, attempt: 0 };

/** A different photo: back to loading, first attempt. */
export function photoStepped(): PhotoLoadState {
  return { ...initialPhotoLoad };
}

/** The image loaded (also after a timeout: a slow photo that arrives wins). */
export function photoLoaded(s: PhotoLoadState): PhotoLoadState {
  return { status: 'loaded', reason: null, attempt: s.attempt };
}

/** onError: only counts while loading; a loaded photo stays loaded. */
export function photoErrored(s: PhotoLoadState): PhotoLoadState {
  return s.status === 'loading' ? { ...s, status: 'failed', reason: 'error' } : s;
}

/** The timer ran out: only counts while still loading. */
export function photoTimedOut(s: PhotoLoadState): PhotoLoadState {
  return s.status === 'loading' ? { ...s, status: 'failed', reason: 'timeout' } : s;
}

/** Try again: the same photo, a new attempt, loading. Ignored unless failed. */
export function photoRetried(s: PhotoLoadState): PhotoLoadState {
  return s.status === 'failed'
    ? { status: 'loading', reason: null, attempt: s.attempt + 1 }
    : s;
}
