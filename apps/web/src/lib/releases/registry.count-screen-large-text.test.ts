import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-count-screen-large-text (2026-12-02): the open cycle
 * count at the largest text sizes release is published at the top, directly
 * below the Liquid Glass draft and above the sign-in alert network mark
 * release. Its one entry is phone only (it names the mobile app), reaches
 * whoever enters a count, carries no link, and says in plain words what changed.
 */
const ID = 'count-screen-large-text-2026-12';
const SIGNIN_NET_ID = 'sign-in-alert-network-mark-2026-12';
const AT = '2026-12-02T12:45:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the open cycle count at the largest text sizes release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the sign-in alert network mark release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[20]?.id).toBe(ID);
    expect(RELEASES[21]?.id).toBe(SIGNIN_NET_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-06T16:06:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === SIGNIN_NET_ID)!.publishedAt),
    );
  });

  it('has one fixed entry for whoever enters a count, with no link', () => {
    expect(release().entries.map((e) => [e.id, e.category])).toEqual([
      ['phone-open-count-large-text', 'fixed'],
    ]);
    expect(release().entries[0]!.audience).toEqual({
      anyPermission: ['stock:adjust'],
      modules: ['cycle_counts'],
    });
    expect(release().entries[0]!.link).toBeUndefined();
  });

  it('says what changed on the phone, in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'In the mobile app',
      'laid out again at the new size',
      'item names and quantities are no longer cut off',
      'What you typed is kept.',
      'On iPhone, the quantity box you tap is now moved fully above the keyboard.',
      'the note at the bottom of the screen moves to the end of the list',
      'The Post button stays where it was.',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no recorded-quantity word, no exclamation marks, no mention of how it was built', () => {
    const text = JSON.stringify(release()).toLowerCase();
    for (const word of ['book', '!', 'claude', 'anthropic', ' ai ', 'security']) {
      expect(text, word).not.toContain(word);
    }
  });
});
