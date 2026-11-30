import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-bundle-search (2026-11-30): the bundle component
 * search release is published at the top, directly below the Liquid Glass
 * draft and above the phone item photos release. Its one entry reaches whoever
 * can manage bundles, carries no link, and says what changed in plain words.
 */
const ID = 'bundle-component-search-2026-11';
const PHOTOS_ID = 'phone-item-photos-2026-11';
const AT = '2026-11-30T23:22:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the bundle component search release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the phone item photos release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(ID);
    expect(RELEASES[2]?.id).toBe(PHOTOS_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(AT);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === PHOTOS_ID)!.publishedAt),
    );
  });

  it('has one entry for whoever can manage bundles, with no link', () => {
    expect(release().entries.map((e) => e.id)).toEqual(['bundle-component-search-solid-list']);
    for (const entry of release().entries) {
      expect(entry.link).toBeUndefined();
      expect(entry.audience).toEqual({ anyPermission: ['bundles:manage'] });
    }
  });

  it('says the search results are a solid list, in the words given', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'Bundle component search is easier to read',
      'the search results for adding a component are now a solid list, so the components underneath no longer show through the text.',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no technical terms, no exclamation marks and no mention of how it was built', () => {
    const text = JSON.stringify(release()).toLowerCase();
    for (const word of ['server', 'route', 'api', 'retry', 'race', 'book', '!', 'claude', 'anthropic']) {
      expect(text, word).not.toContain(word);
    }
  });
});
