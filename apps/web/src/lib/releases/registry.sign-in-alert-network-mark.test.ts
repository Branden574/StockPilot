import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-sign-in-alert-network-mark (2026-12-02): the sign-in
 * alert network mark release is published at the top, directly below the
 * Liquid Glass draft and above the count notes and maintenance release. Its one
 * entry reaches every member (their own alerts), carries no link, and says in
 * plain words what the mark means and what it does not do.
 */
const ID = 'sign-in-alert-network-mark-2026-12';
const COUNT_NOTES_ID = 'count-notes-and-maintenance-2026-12';
const AT = '2026-12-02T10:40:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the sign-in alert network mark release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the count notes release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[16]?.id).toBe(ID);
    expect(RELEASES[17]?.id).toBe(COUNT_NOTES_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-04T22:54:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === COUNT_NOTES_ID)!.publishedAt),
    );
  });

  it('has one entry, for every member, with no link', () => {
    expect(release().entries.map((e) => [e.id, e.category])).toEqual([
      ['sign-in-alert-anonymizing-network', 'improved'],
    ]);
    expect(release().entries[0]!.audience).toBeUndefined();
    expect(release().entries[0]!.link).toBeUndefined();
  });

  it('says what the mark is, where it shows and that nothing is blocked', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'a mark that reads \\"Anonymizing network\\"',
      'your own sign-in alerts',
      'for owners and admins',
      'in the alert email',
      'may not be where the sign-in was really made',
      'Nothing is blocked and nobody is signed out because of the mark.',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no technical terms, no source of the list, no exclamation marks and no mention of how it was built', () => {
    const text = JSON.stringify(release()).toLowerCase();
    for (const word of ['tor', ' exit', 'server', 'route', 'book', '!', 'claude', 'anthropic', 'supabase']) {
      expect(text, word).not.toContain(word);
    }
  });
});
