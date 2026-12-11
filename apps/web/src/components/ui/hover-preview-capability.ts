/**
 * Whether this browser can open a hover preview at all: a primary pointer that
 * hovers and is fine (a mouse or trackpad). A phone or tablet (coarse, no
 * hover) never opens one (ImageHoverPreview skips itself on a coarse pointer),
 * so nothing is fetched for a preview that cannot be seen (N150).
 *
 * False where matchMedia does not exist (the server, an old browser): no
 * warming is the safe answer, and the hover itself still loads its own image.
 */
export const HOVER_PREVIEW_MEDIA = '(hover: hover) and (pointer: fine)';

export function canShowHoverPreview(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(HOVER_PREVIEW_MEDIA).matches;
}
