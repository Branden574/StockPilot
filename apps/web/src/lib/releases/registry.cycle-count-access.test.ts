import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-cycle-count-access (2026-12-06): the cycle counts following warehouse access release
 * (#549) is published at the top, directly below the Liquid Glass draft and above the phone delete account release.
 */
const ID = 'cycle-count-access-2026-12';
const AT = '2026-12-06T20:02:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the cycle counts follow warehouse access release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    // Re-pinned by docs/whats-new-confirmations-and-messages (2026-12-07; was: RELEASES[1]): the clearer confirmations
    // and messages release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[6]?.id).toBe('clearer-confirmations-and-messages-2026-12');
    expect(RELEASES[7]?.id).toBe(ID);
    expect(RELEASES[8]?.id).toBe('phone-delete-account-and-ipad-cards-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated a whole minute in the past and after the release below it, and a newer release now sits above it', () => {
    // Re-pinned by docs/whats-new-confirmations-and-messages (2026-12-07; was: the placeholder takes the same minute): the
    // placeholder now takes the minute of the clearer confirmations and messages release.
    expect(release().publishedAt).toBe(AT);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[8]!.publishedAt));
    expect(Date.parse(RELEASES[5]!.publishedAt)).toBeGreaterThan(Date.parse(AT));
  });

  it('has one improved entry, told to people who read counts, with a link to Cycle counts', () => {
    expect(release().audience).toEqual({
      anyPermission: ['cycle_counts:read', 'stock:adjust'],
      modules: ['cycle_counts'],
    });
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['cycle-count-access', 'improved', 'Cycle counts'],
    ]);
    expect(release().entries[0]!.link).toEqual({
      href: '/dashboard/cycle-counts',
      label: 'Cycle counts',
    });
  });
});
