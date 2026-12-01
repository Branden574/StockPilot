import { describe, expect, it } from 'vitest';

import { clampPhotoIndex, openPhotoLabel, stepPhotoIndex, viewerCaption } from './photo-set-viewer';

describe('photo set viewer helpers', () => {
  it('clamps the index into the set', () => {
    expect(clampPhotoIndex(-3, 4)).toBe(0);
    expect(clampPhotoIndex(9, 4)).toBe(3);
    expect(clampPhotoIndex(2, 4)).toBe(2);
    expect(clampPhotoIndex(2, 0)).toBe(0);
    expect(clampPhotoIndex(Number.NaN, 4)).toBe(0);
  });
  it('steps without wrapping', () => {
    expect(stepPhotoIndex(0, 3, -1)).toBeNull();
    expect(stepPhotoIndex(2, 3, 1)).toBeNull();
    expect(stepPhotoIndex(1, 3, 1)).toBe(2);
    expect(stepPhotoIndex(1, 3, -1)).toBe(0);
    expect(stepPhotoIndex(0, 1, 1)).toBeNull();
  });
  it('labels thumbnails and the viewer', () => {
    expect(openPhotoLabel(2, 3, 'request')).toBe('Open photo 2 of 3 larger');
    expect(openPhotoLabel(1, 2, 'resolution')).toBe('Open resolution proof photo 1 of 2 larger');
    expect(openPhotoLabel(1, 1, 'request')).toBe('Open photo larger');
    expect(viewerCaption(2, 3, 'resolution')).toBe('Resolution proof photo 2 of 3');
    expect(viewerCaption(1, 1, 'request')).toBe('Photo');
  });
});
