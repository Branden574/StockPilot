import { describe, expect, it } from 'vitest';

import { photosNotLoadedCopy } from './maintenance-photos-not-loaded-copy';

describe('photosNotLoadedCopy (B110)', () => {
  it('says the approved sentences', () => {
    expect(photosNotLoadedCopy(1)).toBe('1 photo could not be loaded.');
    expect(photosNotLoadedCopy(3)).toBe('3 photos could not be loaded.');
  });

  it('says nothing when every photo loaded', () => {
    expect(photosNotLoadedCopy(0)).toBeNull();
    expect(photosNotLoadedCopy(-1)).toBeNull();
    expect(photosNotLoadedCopy(Number.NaN)).toBeNull();
  });
});
