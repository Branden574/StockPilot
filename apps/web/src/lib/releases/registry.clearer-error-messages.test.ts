import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-clearer-messages (2026-12-02): the clearer messages
 * release is published at the top, directly below the Liquid Glass draft and
 * above the open cycle count release. Its first entry reaches whoever works with
 * items, its second reaches every member, neither carries a link, and both say
 * in plain words what people now see.
 */
const ID = 'clearer-error-messages-2026-12';
const LARGE_TEXT_ID = 'count-screen-large-text-2026-12';
const AT = '2026-12-02T20:15:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the clearer messages release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the open cycle count release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[21]?.id).toBe(ID);
    expect(RELEASES[22]?.id).toBe(LARGE_TEXT_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-06T20:02:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === LARGE_TEXT_ID)!.publishedAt),
    );
  });

  it('has two fixed entries, one for whoever works with items and one for every member, with no link', () => {
    expect(release().entries.map((e) => [e.id, e.category])).toEqual([
      ['warehouse-access-check-try-again', 'fixed'],
      ['password-change-current-password-message', 'fixed'],
    ]);
    expect(release().entries[0]!.audience).toEqual({ anyPermission: ['items:read'] });
    expect(release().entries[1]!.audience).toBeUndefined();
    for (const e of release().entries) expect(e.link, e.id).toBeUndefined();
  });

  it('says what people now see, in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      "your access couldn't be checked just now",
      'It used to say you have no access.',
      '\\"no warehouse assignment\\"',
      '\\"Something went wrong. Please try again.\\"',
      'Enter your current password',
      'Current password is incorrect',
      'in every case',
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
