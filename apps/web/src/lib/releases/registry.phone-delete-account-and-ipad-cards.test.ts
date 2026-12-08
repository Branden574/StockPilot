import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-email-change-1206 (2026-12-06): the phone release for the delete account check (#777, #773)
 * and the iPad cards and opening animation (#772) is published at the top, directly below the Liquid Glass draft.
 */
const ID = 'phone-delete-account-and-ipad-cards-2026-12';
const AT = '2026-12-06T16:23:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the phone delete account and iPad cards release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the email changes release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[9]?.id).toBe(ID);
    expect(RELEASES[10]?.id).toBe('email-change-own-record-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated a whole minute in the past, after the release below it, and the Liquid Glass placeholder takes the minute of the release above it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(release().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-08T05:19:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[10]!.publishedAt));
  });

  it('has its three entries, for every member', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['phone-settings-delete-password-or-code', 'improved', 'Settings'],
      ['phone-ipad-cards-two-per-row', 'fixed', 'Home'],
      ['phone-opening-animation-whole-name', 'fixed', 'App'],
    ]);
    for (const e of release().entries) expect(e.audience, e.id).toBeUndefined();
  });

  it('quotes the sheet as the app shows it', () => {
    const t = release().entries[0]!.whatChanged + release().entries[0]!.howItAffectsYou;
    expect(t).toContain('"Delete your account?"');
    expect(t).toContain('"Email me a code instead"');
    expect(t).toContain('10 minutes');
    expect(t).toContain('only the newest code works');
  });

  it('uses no angle brackets and says what to do', () => {
    for (const e of release().entries) {
      for (const t of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) {
        expect(t, e.id).not.toMatch(/[<>]/);
      }
      expect(e.whatToDo.length, e.id).toBeGreaterThan(8);
    }
    expect(release().summary).not.toMatch(/[<>]/);
  });
});
