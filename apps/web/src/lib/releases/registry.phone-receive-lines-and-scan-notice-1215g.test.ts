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

/**
 * Added by docs/whats-new-phone-receive-lines-and-scan-notice (2026-12-15): the release
 * `phone-receive-every-line-and-scan-notice-2026-12` covers the phone update of sitting 1215-b (pull request #1222):
 * the receive screen of a purchase order reads every line, and the import review says when a scan kept only part of
 * the document. Its minute is set by scripts/set_minute.sh to the first whole minute after the update is created;
 * the Liquid Glass placeholder takes the same minute. The Notifications change is deliberately not announced.
 */
const ID = 'phone-receive-every-line-and-scan-notice-2026-12';
const PREVIOUS = 'purchase-order-lines-and-import-re-parse-2026-12';
const RECEIVE = 'phone-receive-screen-reads-every-line-of-the-order';
const SCAN = 'phone-import-review-warns-when-a-scan-kept-only-part';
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

describe('the phone receive lines and scan notice release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the purchase order lines release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[15]!.id).toBe(ID);
    expect(RELEASES[16]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[16]!.publishedAt));
    expect(rel().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has two entries in the planned categories and areas, none with a link, and no audience on the release', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [RECEIVE, 'fixed', 'Purchase orders'],
      [SCAN, 'improved', 'Purchase orders'],
    ]);
    for (const e of rel().entries) expect(e.link).toBeUndefined();
    expect(rel().audience).toBeUndefined();
  });

  it('opens with the phone form', () => {
    expect(rel().summary.startsWith('In the iPhone app, version 1.5.0 and later (people on an older version get it after updating from the App Store), ')).toBe(true);
  });
});

describe('the phone receive lines and scan notice release: who is told what', () => {
  it('gives each entry the gate of its screen', () => {
    expect(entry(RECEIVE).audience).toEqual({ anyPermission: ['purchase_orders:read'], modules: ['purchase_orders'] });
    expect(entry(SCAN).audience).toEqual({
      anyPermission: ['purchase_orders:read', 'purchase_orders:manage'],
      modules: ['po_imports'],
    });
  });

  it('offers each reader only the entries the reader can use, and leads the key /api/version serves', () => {
    const nobody = viewer('viewer', [], []);
    const everything = viewer('owner', ['purchase_orders:read', 'purchase_orders:manage'], ['purchase_orders', 'po_imports']);
    expect(entryIdsFor(nobody)).toEqual([]);
    expect(entryIdsFor(everything)).toEqual([RECEIVE, SCAN]);
    expect(entryIdsFor(viewer('staff', ['purchase_orders:read'], ['purchase_orders']))).toEqual([RECEIVE]);
    expect(entryIdsFor(viewer('staff', ['purchase_orders:read'], ['po_imports']))).toEqual([SCAN]);
    expect(entryIdsFor(viewer('manager', ['purchase_orders:manage'], ['po_imports']))).toEqual([SCAN]);
    expect(entryIdsFor(viewer('manager', ['purchase_orders:manage'], []))).toEqual([]);
    expect(visibleReleases(RELEASES, nobody).map((r) => r.id)).not.toContain(ID);
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the phone receive lines and scan notice release: the words', () => {
  it('says what the receive screen does now, the load error and Try again, and that it only matters for very long orders', () => {
    const e = entry(RECEIVE);
    expect(e.title).toContain('On the phone');
    expect(e.whatChanged).toContain('now reads every line of the order before it shows it');
    expect(e.whatChanged).toContain('Before, it showed the first 1,000 lines.');
    expect(e.whatChanged).toContain('"Fully received" on the footer now appears only when no line is left to receive, over every line');
    expect(e.whatChanged).toContain('scanning an item finds a line past the 1,000th');
    expect(e.whatChanged).toContain('"Could not load this PO" with Try again, instead of a shorter order');
    expect(e.whyItMatters).toBe('This only matters for very long orders; an order of 1,000 lines or fewer looks as before.');
    expect(e.howItAffectsYou).toContain('takes longer to open');
    expect(e.whatChanged).not.toMatch(/pull to retry|wrong/i);
  });

  it('quotes the scan warning word for word, with the comma count and what it supersedes', () => {
    const e = entry(SCAN);
    expect(e.whatChanged).toContain(
      '"Only the first 500 lines of this scan were kept. N more lines were read and left out, so this import is not the whole document. Add the rest another way, for example by scanning the remaining pages as a separate import."',
    );
    expect(e.whatChanged).toContain('for example 1,203');
    expect(e.howItAffectsYou).toContain('takes the place of the earlier note that the phone does not show the warning');
    expect(e.howItAffectsYou).toContain('Scans made before the web began counting the lines left out');
  });

  it('says nothing about the Notifications screen, and gives no timing', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(notifications?|faster|quicker)\b/i);
      expect(text).not.toMatch(/\b\d+\s*(seconds?|ms|milliseconds?|minutes?)\b/i);
    }
  });

  it('uses no internal term, id or production figure, no emoji, and never the word book', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|books?|snapshot|Zendesk|cache|claim)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
