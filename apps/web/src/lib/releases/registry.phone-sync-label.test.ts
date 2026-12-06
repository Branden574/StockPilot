import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-phone-sync-label (2026-12-03): the phone sync label
 * release is published at the top, directly below the Liquid Glass draft and
 * above the clearer refusals release. It has two fixed entries for every
 * iPhone app user (no audience, no link): the Home sync label after sign-in or
 * an account switch, and the delete account sheet buttons at the largest text
 * sizes. It says in plain words what changed and how the update arrives.
 */
const ID = 'phone-sync-label-2026-12';
const REFUSALS_ID = 'clearer-refusals-and-audit-details-2026-12';
const AT = '2026-12-03T10:35:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the phone sync label release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the clearer refusals release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[15]?.id).toBe(ID);
    expect(RELEASES[16]?.id).toBe(REFUSALS_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-06T20:02:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === REFUSALS_ID)!.publishedAt),
    );
  });

  it('has two fixed entries for every iPhone app user, with no audience and no link', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['phone-sync-label-after-sign-in', 'fixed', 'Mobile app'],
      ['phone-delete-account-sheet-large-text', 'fixed', 'Mobile app'],
    ]);
    for (const entry of release().entries) {
      expect(entry.audience).toBeUndefined();
      expect(entry.link).toBeUndefined();
    }
  });

  it('says what changed and how the update arrives, in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'shows how many are pending straight away, then \\"Syncing…\\", then \\"All synced\\" once they are sent',
      'it shows \\"Syncing…\\" until that account\'s own count has been read',
      'the label could say \\"All synced\\" while changes were still waiting to be sent',
      'the Cancel and Delete account buttons now stack at the largest accessibility text sizes, so their words are no longer split',
      'The update arrives on its own the next time you open the app',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no recorded-quantity word, no exclamation marks, no mention of the tour or security', () => {
    const text = JSON.stringify(release()).toLowerCase();
    for (const word of ['book', '!', 'tour', 'secur', 'attack', 'bypass', 'vulnerab', 'exploit']) {
      expect(text, word).not.toContain(word);
    }
  });
});
