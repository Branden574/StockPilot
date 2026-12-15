import { describe, expect, it } from 'vitest';

import { entriesCutCopy } from './list-limit-copy';

describe('entriesCutCopy', () => {
  it('says how many entries are shown of how many there are, with thousands separators', () => {
    expect(entriesCutCopy(1000, 1240)).toBe('Showing the first 1,000 of 1,240 entries.');
  });

  it('says nothing when every entry is shown', () => {
    expect(entriesCutCopy(3, 3)).toBeNull();
    expect(entriesCutCopy(0, 0)).toBeNull();
  });

  it('says nothing when the rows shown outnumber the count (a read that raced a delete)', () => {
    expect(entriesCutCopy(5, 4)).toBeNull();
  });

  it('says nothing when no row is shown at all (nothing to be a "first" of)', () => {
    expect(entriesCutCopy(0, 7)).toBeNull();
  });
});
