import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { EXPORT_CSV_ROW_LIMIT, EXPORT_FILE_ROW_LIMIT, EXPORT_SORTED_ROW_LIMIT, formatCount } from '@/lib/exports/export-limits';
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
// Re-pinned by docs/whats-new-long-lists-imports-order-form (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T07:44:00Z): the published release long-lists-imports-and-the-public-order-form-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T09:49:00Z. Nothing is loosened.

/**
 * Added by docs/whats-new-export-photos-counts-tabs (2026-12-15): the release
 * `exports-photos-accounts-counts-and-background-tabs-2026-12` covers five web changes: the items export
 * (pull request #1204), the photo maps of Place an Order (#1205), the Accounts counts (#1206), the background
 * tab rules for permission changes (#1208) and the Excel fix (#1209). It is published at 2026-12-15T07:44:00Z, the
 * first whole minute at or after the last of the five went live (07:43:24Z), and the Liquid Glass placeholder
 * takes the same minute.
 */
const ID = 'exports-photos-accounts-counts-and-background-tabs-2026-12';
const PREVIOUS = 'item-boxes-on-five-screens-search-all-items-2026-12';
const EXCEL = 'excel-exports-and-excel-isbn-reading-work-again';
const EXPORT = 'csv-export-holds-100000-rows-and-says-what-each-file-holds';
const PHOTOS = 'item-photo-changes-show-in-place-an-order-on-the-next-visit';
const ACCOUNTS = 'accounts-counts-show-the-true-totals';
const TABS = 'background-tabs-wait-to-show-access-changes';
const AT = '2026-12-15T07:44:00Z';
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

describe('the exports, photos, Accounts counts and tabs release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the item boxes release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[19]!.id).toBe(ID);
    expect(RELEASES[20]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[20]!.publishedAt));
    expect(rel().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has five entries in the planned categories and areas, none with a link, and the release itself has no audience', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [EXCEL, 'fixed', 'Web app'],
      [EXPORT, 'improved', 'Items and Books'],
      [PHOTOS, 'fixed', 'Orders'],
      [ACCOUNTS, 'fixed', 'Customers'],
      [TABS, 'improved', 'Web app'],
    ]);
    for (const e of rel().entries) expect(e.link).toBeUndefined();
    expect(rel().audience).toBeUndefined();
  });
});

describe('the exports, photos, Accounts counts and tabs release: who is told what', () => {
  it('gives each entry the gate of its own screen, and the tabs entry none, so nobody who can use a screen is left out', () => {
    expect(entry(EXPORT).audience).toEqual({ anyPermission: ['items:export'] });
    expect(entry(PHOTOS).audience).toEqual({ anyPermission: ['orders:request'], modules: ['orders'] });
    expect(entry(ACCOUNTS).audience).toEqual({ anyPermission: ['customers:manage'], modules: ['b2b_portal'] });
    expect(entry(TABS).audience).toBeUndefined();
    expect(entry(EXCEL).audience).toBeUndefined();
  });

  it('offers every reader the release first, with the entries the reader can use, and leads the key /api/version serves', () => {
    const nobody = viewer('viewer', [], []);
    const everything = viewer('owner', ['items:export', 'orders:request', 'customers:manage'], ['orders', 'b2b_portal']);
    expect(entryIdsFor(nobody)).toEqual([EXCEL, TABS]);
    expect(entryIdsFor(everything)).toEqual([EXCEL, EXPORT, PHOTOS, ACCOUNTS, TABS]);
    expect(entryIdsFor(viewer('manager', ['items:export'], []))).toEqual([EXCEL, EXPORT, TABS]);
    expect(entryIdsFor(viewer('manager', ['orders:request'], []))).toEqual([EXCEL, TABS]);
    expect(entryIdsFor(viewer('manager', ['orders:request'], ['orders']))).toEqual([EXCEL, PHOTOS, TABS]);
    expect(entryIdsFor(viewer('manager', ['customers:manage'], ['b2b_portal']))).toEqual([EXCEL, ACCOUNTS, TABS]);
    expect(buildReleaseList(RELEASES, nobody, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
  });
});

describe('the exports, photos, Accounts counts and tabs release: the words', () => {
  it('says the Excel fix without a date, a duration, a library or an error code, and keeps CSV out of it', () => {
    const e = entry(EXCEL);
    expect(e.category).toBe('fixed');
    expect(e.whatChanged).toContain('had stopped working, and work again');
    expect(e.whatChanged).toContain('CSV export kept working throughout');
    expect(e.whatToDo).toBe('If an Excel or PDF export failed for you recently, try it again.');
    for (const text of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) {
      expect(text).not.toMatch(/exceljs|uuid|node|package|library|ERR_|\b\d{4}-\d{2}\b|since|days?\b|weeks?\b|hours?\b/i);
    }
  });

  it('says the export limits with the numbers the export code holds, and promises nothing beyond them', () => {
    const t = entry(EXPORT).whatChanged;
    expect(EXPORT_CSV_ROW_LIMIT).toBe(100_000);
    expect(EXPORT_SORTED_ROW_LIMIT).toBe(10_000);
    expect(EXPORT_FILE_ROW_LIMIT).toBe(1_000);
    expect(t).toContain(`up to ${formatCount(EXPORT_CSV_ROW_LIMIT)} rows`);
    expect(t).toContain(`up to ${formatCount(EXPORT_SORTED_ROW_LIMIT)} rows`);
    expect(t).toContain(`up to ${formatCount(EXPORT_SORTED_ROW_LIMIT)} items`);
    expect(t).toContain(`first ${formatCount(EXPORT_FILE_ROW_LIMIT)} rows`);
    expect(t).toContain('under the file formats');
    for (const stop of ['Cancel', 'the X', 'Escape', 'a click outside']) expect(t).toContain(stop);
    expect(t).toContain('Preparing 1,000 items');
    expect(t).toContain('Before, every export stopped at 1,000 rows.');
    expect(entry(EXPORT).howItAffectsYou).toContain('choose CSV');
  });

  it('says the photo change shows on the next visit, names the four hours, and says nothing about a broken image', () => {
    const e = entry(PHOTOS);
    expect(e.whatChanged).toContain('on the web the next time you open it');
    expect(e.whatChanged).toContain('pull down on Place an Order');
    expect(e.whatChanged).toContain('without a pull the phone can still take up to four hours');
    expect(e.whatChanged).toContain('up to four hours');
    expect(e.howItAffectsYou).toContain('up to four hours');
    for (const text of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) {
      expect(text).not.toMatch(/broken|missing image|blank|error/i);
    }
  });

  it('quotes the Accounts count line and the cut sentence as the page writes them', () => {
    const e = entry(ACCOUNTS);
    expect(e.whatChanged).toContain('"Catalog (N)"');
    expect(e.whatChanged).toContain('"N priced items"');
    expect(e.whatChanged).toContain('"Showing the first 1,000 of 1,250 entries."');
    expect(e.whyItMatters).toContain('stopped at 1,000');
    expect(e.howItAffectsYou).toContain('has not changed');
  });

  it('keeps the tabs entry to two short sentences, with the two seconds, and nothing about load', () => {
    const e = entry(TABS);
    expect(e.whatChanged.match(/\. /g)?.length ?? 0).toBe(1);
    expect(e.whatChanged.endsWith('.')).toBe(true);
    expect(e.whatChanged).toContain('while it is hidden');
    expect(e.whatChanged).toContain('within about two seconds');
    expect(e.whatChanged.length).toBeLessThan(260);
    for (const text of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou]) {
      expect(text).not.toMatch(/\b(load|servers?|requests?|traffic)\b/i);
    }
  });

  it('uses no internal term, no id, no pull request number, no emoji and never the word book for a recorded quantity', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|F11|S\d+)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      // Books are items here; the word is allowed only as "items or books".
      expect(text.replace(/items or books/g, '')).not.toMatch(/\bbooks?\b/i);
    }
    expect(entry(EXPORT).whatChanged).toContain('items or books');
  });
});
