import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-policy-signoff-phone (2026-11-28): the policy
 * sign-off release for the phone app is published at the top, directly below
 * the Liquid Glass draft and above the website's policy sign-off release. Its
 * one entry has no audience and no link, so every member sees it, and it
 * repeats nothing the website's release says.
 */
const ID = 'policy-sign-off-phone-2026-11';
const WEB_ID = 'policy-sign-off-2026-11';
const AT = '2026-11-28T17:25:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the policy sign-off in the phone app release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the website release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(ID);
    expect(RELEASES[2]?.id).toBe(WEB_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(AT);
    expect(Date.parse(release().publishedAt)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === WEB_ID)!.publishedAt),
    );
  });

  it('has one entry for every member, with no link, naming the screens as the phone shows them', () => {
    expect(release().entries).toHaveLength(1);
    const [entry] = release().entries;
    expect(entry!.audience).toBeUndefined();
    expect(entry!.link).toBeUndefined();
    const text = JSON.stringify(release());
    for (const words of [
      'Policies',
      'I have read and agree',
      'A policy needs your acknowledgement',
      'Read the policy',
      'Hide for now',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('promises nothing about legal validity and says nothing about how it is built', () => {
    const text = JSON.stringify(release()).toLowerCase();
    for (const word of ['legally binding', 'legal advice', 'signature', 'book', 'hash', 'api']) {
      expect(text, word).not.toContain(word);
    }
  });

});
