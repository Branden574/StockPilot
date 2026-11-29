import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-upload-messages (2026-11-29): the clearer upload
 * messages release is published at the top, directly below the Liquid Glass
 * draft and above the phone policy sign-off release. Its one entry has no
 * audience and no link, so every member sees it, and it says nothing about
 * how files are inspected or any limit.
 */
const ID = 'upload-messages-2026-11';
const PHONE_POLICY_ID = 'policy-sign-off-phone-2026-11';
const AT = '2026-11-29T08:30:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the clearer upload messages release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the phone policy release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(ID);
    expect(RELEASES[2]?.id).toBe(PHONE_POLICY_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(AT);
    expect(Date.parse(release().publishedAt)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === PHONE_POLICY_ID)!.publishedAt),
    );
  });

  it('has one entry for every member, with no link, that names both messages and what to do', () => {
    expect(release().entries).toHaveLength(1);
    const [entry] = release().entries;
    expect(entry!.audience).toBeUndefined();
    expect(entry!.link).toBeUndefined();
    const text = JSON.stringify(release());
    for (const words of [
      'too large for us to check',
      'Print to PDF',
      'dimensions are too large',
      'Export a smaller copy of the picture',
      'Bulk ISBN import',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('says nothing about how files are inspected or any limit', () => {
    const text = JSON.stringify(release()).toLowerCase();
    for (const word of ['book', 'megabyte', ' mb', 'pixel', 'scan', 'virus', 'malware', 'inspect']) {
      expect(text, word).not.toContain(word);
    }
  });
});
