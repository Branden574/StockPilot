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
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(ID);
    expect(RELEASES[2]?.id).toBe('phone-delete-account-and-ipad-cards-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated a whole minute in the past, after the release below it, and the placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(AT);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[2]!.publishedAt));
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
