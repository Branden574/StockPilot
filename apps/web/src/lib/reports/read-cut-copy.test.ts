import { describe, expect, it } from 'vitest';

import { bundleShortagesCutCopy } from './read-cut-copy';

describe('bundleShortagesCutCopy', () => {
  it('says nothing when every event was counted', () => {
    expect(bundleShortagesCutCopy(null)).toBeNull();
  });

  it('says how many of how many when the total is known', () => {
    expect(bundleShortagesCutCopy({ counted: 50000, total: 61200 })).toBe(
      'Only the most recent 50,000 of 61,200 shortage events in this period are counted, so the events and units short are lower than the real figures. Choose a shorter period to count every event.',
    );
  });

  it('says there are more when the total could not be read', () => {
    expect(bundleShortagesCutCopy({ counted: 50000, total: null })).toBe(
      'Only the most recent 50,000 shortage events in this period are counted, and there are more, so the events and units short are lower than the real figures. Choose a shorter period to count every event.',
    );
  });
});

import { bundleShortagesCutSubtitle } from './read-cut-copy';

describe('bundleShortagesCutSubtitle', () => {
  it('is null when every event was counted', () => {
    expect(bundleShortagesCutSubtitle(null)).toBeNull();
  });

  it('names how many of how many in a few words', () => {
    expect(bundleShortagesCutSubtitle({ counted: 50000, total: 61200 })).toBe(
      'Incomplete: 50,000 of 61,200 shortage events counted',
    );
  });

  it('says there are more when the total is unknown', () => {
    expect(bundleShortagesCutSubtitle({ counted: 50000, total: null })).toBe(
      'Incomplete: 50,000 shortage events counted, and there are more',
    );
  });
});
