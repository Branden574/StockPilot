import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-lists-text-size (2026-12-02): the phone lists release
 * is published at the top, directly below the Liquid Glass draft and above the
 * clearer messages release. It has one fixed entry, for every phone user (no
 * audience), with no link, and it says in plain words what changed and what to
 * do about the update.
 */
const ID = 'phone-lists-text-size-2026-12';
const CLEARER_ID = 'clearer-error-messages-2026-12';
const AT = '2026-12-02T21:35:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the phone lists and text size release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the clearer messages release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[18]?.id).toBe(ID);
    expect(RELEASES[19]?.id).toBe(CLEARER_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    // Re-pinned by docs/whats-new-paused-key-list (2026-12-02; was: AT): the paused key list release is published directly below the draft, so the placeholder takes its minute, 2026-12-02T22:15:00Z.
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-06T16:06:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === CLEARER_ID)!.publishedAt),
    );
  });

  it('has one fixed entry for every phone user, with no audience and no link', () => {
    expect(release().entries.map((e) => [e.id, e.category])).toEqual([
      ['phone-lists-text-size-change', 'fixed'],
    ]);
    expect(release().entries[0]!.audience).toBeUndefined();
    expect(release().entries[0]!.link).toBeUndefined();
  });

  it('says what changed, which screens it covers and how to get the update, in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'In the mobile app',
      'lay their words out again at the new size',
      'Home, Items, Receive, Cycle counts, Exceptions, Maintenance, Returns, Staging',
      "managing an order's items and the order totals report",
      'the side menu, the Tour button and the bar that appears when you select items',
      'Your search, filters, selections and place in the list are kept.',
      'tap Restart now when the app says Update ready, or close the app completely and open it again',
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
