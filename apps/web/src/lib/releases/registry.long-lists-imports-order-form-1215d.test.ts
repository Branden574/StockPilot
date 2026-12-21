import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';
// Re-pinned by whatsnew/phone-count-done-and-scan-back
// Re-pinned by whatsnew/phone-long-counts
// Re-pinned by docs/whats-new-phone-lists-and-retry
// Re-pinned by docs/whats-new-report-pdfs
// Re-pinned by docs/whats-new-reports-count-every-row
// Re-pinned by docs/whats-new-charter-lists
// Re-pinned by docs/whats-new-phone-reinstall-sign-in
// Re-pinned by docs/whats-new-long-lists-load-more (2026-12-20; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-19T18:32:00Z): the published release long-lists-load-more-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its minute 2026-12-20T18:25:00Z, and a reader without Items read keeps the public order lists release or an older one as the newest notice. Nothing is loosened.
// Re-pinned by docs/whats-new-public-order-lists-rentals (2026-12-19; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-19T09:00:00Z): the published release public-order-lists-and-rental-orders-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its stand-in minute 2026-12-19T09:30:00Z, and a reader who may neither approve orders nor manage public links keeps the purchase order status or an older release as the newest notice. Nothing is loosened.
// Re-pinned by docs/whats-new-purchase-order-status (2026-12-19; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T21:56:00Z): the published release purchase-order-received-line-by-line-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its stand-in minute 2026-12-19T09:00:00Z, and a reader without Purchase orders read keeps the authenticator change emails release as the newest notice. Nothing is loosened.
// Re-pinned by whatsnew/authenticator-change-emails (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T18:33:00Z): the published release authenticator-changes-are-emailed-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T21:56:00Z. Nothing is loosened.
// Re-pinned by whatsnew/tracking-page-return-button-2026-12 (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T17:56:00Z): the published release tracking-page-return-button-for-older-orders-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T18:33:00Z. Nothing is loosened.
// Re-pinned by whatsnew/assign-delivery-list-2026-12 (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T13:26:00Z): the published release assign-delivery-list-skips-disabled-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T17:56:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-order-load-error (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T11:17:00Z): the published release phone-order-load-error-try-again-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T13:26:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-receive-lines-and-scan-notice (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T10:56:00Z): the published release phone-receive-every-line-and-scan-notice-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T11:17:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-purchase-order-lines-and-import-re-parse (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T10:15:00Z): the published release purchase-order-lines-and-import-re-parse-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T10:56:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-photos-and-import-lines (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T09:49:00Z): the published release phone-order-photos-and-import-review-lines-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T10:15:00Z. Nothing is loosened.

/**
 * Added by docs/whats-new-long-lists-imports-order-form (2026-12-15): the release
 * `long-lists-imports-and-the-public-order-form-2026-12` covers three web changes: the Customers list, the Price
 * lists list and the item family suggestions saying when they stop before the end (pull request #1212), the
 * purchase order import approval reading every line (#1213) and the public order page saying how many items a long
 * link holds (#1214). It is published at 2026-12-15T09:49:00Z, the first whole minute at
 * or after the last of the three went live (09:48:17Z), and the Liquid Glass placeholder takes the same minute.
 */
const ID = 'long-lists-imports-and-the-public-order-form-2026-12';
const PREVIOUS = 'exports-photos-accounts-counts-and-background-tabs-2026-12';
const LISTS = 'lists-say-when-they-stop-before-the-end';
const IMPORTS = 'purchase-order-import-approval-reads-every-line';
const PUBLIC = 'public-order-links-with-over-500-items-say-how-many';
const AT = '2026-12-15T09:49:00Z';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => rel().entries.find((e) => e.id === id)!;
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];
const viewer = (role: ReleaseViewer['role'], permissions: string[], enabledModules: string[]): ReleaseViewer =>
  ({ role, permissions, enabledModules }) as ReleaseViewer;
const entryIdsFor = (v: ReleaseViewer) =>
  visibleReleases(RELEASES, v)
    .find((r) => r.id === ID)
    ?.entries.map((e) => e.id) ?? [];

describe('the long lists, imports and public order form release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the exports release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[18]!.id).toBe(ID);
    expect(RELEASES[19]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[19]!.publishedAt));
    expect(rel().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has three entries in the planned categories and areas, none with a link, and no audience on the release', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [LISTS, 'improved', 'Customers'],
      [IMPORTS, 'fixed', 'Purchase orders'],
      [PUBLIC, 'improved', 'Public request links'],
    ]);
    for (const e of rel().entries) expect(e.link).toBeUndefined();
    expect(rel().audience).toBeUndefined();
  });
});

describe('the long lists, imports and public order form release: who is told what', () => {
  it('gives the lists entry no audience (three screens, different gates) and the other two the gate of their screen', () => {
    expect(entry(LISTS).audience).toBeUndefined();
    expect(entry(IMPORTS).audience).toEqual({ anyPermission: ['purchase_orders:manage'], modules: ['po_imports'] });
    expect(entry(PUBLIC).audience).toEqual({ anyPermission: ['public_links:manage'] });
  });

  it('offers every reader the release first, with the entries the reader can use, and leads the key /api/version serves', () => {
    const nobody = viewer('viewer', [], []);
    const everything = viewer('owner', ['purchase_orders:manage', 'public_links:manage'], ['po_imports']);
    expect(entryIdsFor(nobody)).toEqual([LISTS]);
    expect(entryIdsFor(everything)).toEqual([LISTS, IMPORTS, PUBLIC]);
    expect(entryIdsFor(viewer('manager', ['purchase_orders:manage'], []))).toEqual([LISTS]);
    expect(entryIdsFor(viewer('manager', ['purchase_orders:manage'], ['po_imports']))).toEqual([LISTS, IMPORTS]);
    expect(entryIdsFor(viewer('manager', ['public_links:manage'], []))).toEqual([LISTS, PUBLIC]);
    expect(buildReleaseList(RELEASES, nobody, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
  });
});

describe('the long lists, imports and public order form release: the words', () => {
  it('names the two limits, quotes the two Accounts sentences and says what the families page says', () => {
    const t = entry(LISTS).whatChanged;
    expect(t).toContain('500 newest customers');
    expect(t).toContain('first 200 price lists by name');
    expect(t).toContain('"Showing the 500 newest customers."');
    expect(t).toContain('"Showing the first 200 price lists by name."');
    expect(t).toContain('first 1,000 ungrouped items by name');
    expect(entry(LISTS).howItAffectsYou).toContain('only for very long lists');
  });

  it('says what the import approval does now, that it matters past 1,000 lines, and claims nothing about any order', () => {
    const e = entry(IMPORTS);
    expect(e.whatChanged).toContain('reads every line of the import, however long');
    expect(e.whatChanged).toContain('more than 1,000 lines');
    expect(e.whyItMatters).toBe('It matters only for imports longer than 1,000 lines.');
    for (const text of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) {
      expect(text).not.toMatch(/\b(lost|missing|wrong total|affected|your orders?)\b/i);
    }
  });

  it('quotes the public order sentence, and says nothing about a phone', () => {
    const e = entry(PUBLIC);
    expect(e.whatChanged).toContain('"Showing the first 500 of N items."');
    expect(e.whatChanged).toContain('Every item shown can be ordered, and its photo is shown when it has one.');
    expect(e.whatChanged).toContain('more than 500 items');
    expect(e.whatChanged).toContain('500 items or fewer is unchanged');
    for (const text of texts()) expect(text).not.toMatch(/\b(phone|iPhone|app)\b/i);
  });

  it('uses no internal term, id or figure, no emoji, and never the word book', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|books?|snapshot)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
