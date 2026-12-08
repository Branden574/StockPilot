import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by release-notes/settings-messages-and-page-rules (2026-12-08): the settings messages and page rules release
 * (PRs #835, #836, #837, #839, #840, #841 and #843, web only) is published at the top, directly below the Liquid
 * Glass draft and above the messages and permission rules release.
 */
const ID = 'security-settings-messages-and-page-rules-2026-12';
const AT = '2026-12-08T03:50:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the settings messages and page rules release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[2]?.id).toBe(ID);
    expect(RELEASES[3]?.id).toBe('messages-organization-and-permission-rules-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it("is dated a whole minute in the past, after the release below it, and the placeholder takes the newer plain refusals release's minute", () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-08T05:19:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[3]!.publishedAt));
  });

  it('has the eleven entries, in order', () => {
    expect(release().audience).toBeUndefined();
    expect(release().entries).toHaveLength(11);
    expect(release().entries.map((e) => e.id)).toEqual([
      'security-settings-say-what-could-not-be-confirmed',
      'profile-keys-integrations-say-what-could-not-be-confirmed',
      'webhook-buttons-wait-for-their-answer',
      'overview-value-chart-controls-for-managers',
      'team-own-row-no-change-role-or-remove',
      'help-lists-only-tours-you-can-open',
      'demo-scenarios-follow-your-access',
      'search-and-shortcuts-follow-page-permissions',
      'purchase-order-buttons-follow-manage-permission',
      'cycle-counts-say-when-warehouse-access-could-not-be-checked',
      'movements-days-follow-organization-midnight',
    ]);
  });

  // The Overview entry has a link and no audience, so it reaches every member (OPEN_TO_EVERY_MEMBER in the
  // registry-wide test). This fails if the Overview page ever gains a page-level permission or module check.
  it('tells the Overview entry to every member because the Overview page checks only requireOrgContext()', () => {
    const e = release().entries.find((x) => x.id === 'overview-value-chart-controls-for-managers')!;
    expect(e.link?.href).toBe('/dashboard');
    expect(e.audience).toBeUndefined();
    const page = readFileSync(resolve(__dirname, '../../app/(dashboard)/dashboard/page.tsx'), 'utf8');
    expect(page).toContain('const ctx = await requireOrgContext();');
    expect(page).not.toContain('redirect(');
    expect(page).not.toMatch(/await (assertPermission|assertModuleEnabled)\(/);
  });
});
