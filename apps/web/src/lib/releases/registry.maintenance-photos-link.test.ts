import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-maintenance-photos-link (2026-12-01): the maintenance
 * photos link release is published at the top, directly below the Liquid Glass
 * draft and above the PO import number release. Its one entry reaches whoever
 * can submit or manage maintenance requests, carries no link, and says what
 * changed in plain words.
 */
const ID = 'maintenance-photos-link-2026-12';
const PO_ID = 'po-import-keeps-number-2026-11';
const AT = '2026-12-01T11:08:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the maintenance photos link release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the PO import number release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(ID);
    expect(RELEASES[2]?.id).toBe(PO_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(AT);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === PO_ID)!.publishedAt),
    );
  });

  it('has one entry for whoever can submit or manage maintenance requests, with no link', () => {
    expect(release().entries.map((e) => e.id)).toEqual(['maintenance-photos-link']);
    const entry = release().entries[0]!;
    expect(entry.link).toBeUndefined();
    expect(entry.audience).toEqual({
      anyPermission: ['maintenance_requests:submit', 'maintenance_requests:manage'],
      modules: ['maintenance_requests'],
    });
  });

  it('says what changed, in the words given', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'Maintenance emails link to the request photos',
      'The link opens a page with the request and its photos, including photos added later, without signing in.',
      'A link works for about 180 days from when it was made.',
      'the link then stops working, including in emails already sent',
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
