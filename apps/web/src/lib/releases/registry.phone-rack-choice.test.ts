import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-phone-rack-choice (2026-12-04): the phone rack choice
 * release is published at the top, directly below the Liquid Glass draft and above
 * the racks shown first on the pick page release. It has four entries for every
 * member (no audience, no link): the phone pick screen lists the racks and lets the
 * picker choose, Complete picking says where the stock will come from, a decimal
 * quantity and the largest text sizes, and an item on more than one line or on one
 * rack. It says nothing about how anything could be misused.
 */
const ID = 'phone-rack-choice-2026-12';
const RACKS_ID = 'picking-racks-shown-first-2026-12';
const AT = '2026-12-04T09:45:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the phone rack choice release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the racks shown first release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[12]?.id).toBe(ID);
    expect(RELEASES[13]?.id).toBe(RACKS_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-07T04:12:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === RACKS_ID)!.publishedAt),
    );
  });

  it('has four entries for every member, with no audience, no link and at most 600 characters changed', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['phone-pick-choose-rack', 'new', 'Picking'],
      ['phone-complete-picking-shows-racks', 'improved', 'Picking'],
      ['phone-pick-quantities-and-large-text', 'fixed', 'Picking'],
      ['pick-same-item-on-more-lines-and-one-rack', 'improved', 'Picking'],
    ]);
    for (const entry of release().entries) {
      expect(entry.audience).toBeUndefined();
      expect(entry.link).toBeUndefined();
      expect(entry.whatChanged.length).toBeLessThanOrEqual(600);
    }
  });

  it('says what changed in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'lists the racks holding each item, with the suggested rack first',
      'tap a different rack, or use \\"Split across racks\\" to take whole units from more than one rack',
      'If you choose nothing, stock is taken in the usual order, as before',
      'If the racks cannot be loaded, picking still works and stock is taken in the usual order',
      'now always asks first and shows \\"Where the stock will come from:\\"',
      '\\"Change racks\\" takes you back',
      'for example 2.5, now shows exactly as saved',
      'At the largest text sizes the rack rows stack so nothing is cut off',
      'the same item on more than one line, those lines list their racks but the rack is not chosen',
      'They are taken in the usual order, and the confirmation says so',
      'is on only one rack no longer offers \\"Split across racks\\"',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no recorded-quantity word, no exclamation marks, nothing about misuse', () => {
    const text = JSON.stringify(release()).toLowerCase();
    expect(text).not.toMatch(/\bbook/);
    for (const word of ['!', 'secur', 'attack', 'bypass', 'vulnerab', 'exploit', 'leak', 'abuse', 'misuse']) {
      expect(text, word).not.toContain(word);
    }
  });
});
