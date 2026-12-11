import { afterEach, describe, expect, it, vi } from 'vitest';

import { canShowHoverPreview, HOVER_PREVIEW_MEDIA } from './hover-preview-capability';

function stubMatchMedia(matches: (q: string) => boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((q: string) => ({ matches: matches(q), media: q })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('canShowHoverPreview', () => {
  it('is true for a mouse or trackpad (hover and a fine pointer)', () => {
    stubMatchMedia((q) => q === HOVER_PREVIEW_MEDIA);
    expect(canShowHoverPreview()).toBe(true);
  });

  it('is false for a phone or tablet (coarse, no hover)', () => {
    stubMatchMedia(() => false);
    expect(canShowHoverPreview()).toBe(false);
  });

  it('is false where matchMedia does not exist', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(canShowHoverPreview()).toBe(false);
  });
});
