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

/**
 * Added by docs/whats-new-purchase-order-lines-and-import-re-parse (2026-12-15): the release
 * `purchase-order-lines-and-import-re-parse-2026-12` covers three pull requests: the purchase order reading every
 * line (#1216), the import re-parse starting only from an open import with its two sentences and the skip fix
 * (#1219), and the phone count lines (#1218). Its minute is set by scripts/set_minute.sh to the first whole minute
 * at or after the last of the three goes live; the Liquid Glass placeholder takes the same minute.
 */
const ID = 'purchase-order-lines-and-import-re-parse-2026-12';
const PREVIOUS = 'phone-order-photos-and-import-review-lines-2026-12';
const ORDER = 'purchase-order-shows-and-keeps-every-line';
const SCAN = 'purchase-order-scan-says-when-it-kept-only-part';
const REPARSE = 'import-re-parse-starts-only-from-an-open-import';
const NOT_SAVED = 'import-re-parse-that-could-not-be-saved-says-so';
const SKIP = 'skipping-and-unskipping-an-import-line-keeps-its-item';
const COUNTS = 'phone-open-cycle-counts-of-more-than-1000-lines-arrive-with-their-lines';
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

describe('the purchase order lines and import re-parse release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the phone photos release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[16]!.id).toBe(ID);
    expect(RELEASES[17]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[17]!.publishedAt));
    expect(rel().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has six entries in the planned categories and areas, none with a link, and no audience on the release', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [ORDER, 'fixed', 'Purchase orders'],
      [SCAN, 'improved', 'Purchase orders'],
      [REPARSE, 'fixed', 'Purchase orders'],
      [NOT_SAVED, 'improved', 'Purchase orders'],
      [SKIP, 'fixed', 'Purchase orders'],
      [COUNTS, 'fixed', 'Cycle counts'],
    ]);
    for (const e of rel().entries) expect(e.link).toBeUndefined();
    expect(rel().audience).toBeUndefined();
  });
});

describe('the purchase order lines and import re-parse release: who is told what', () => {
  it('gives each entry the gate of its screen', () => {
    expect(entry(ORDER).audience).toEqual({ anyPermission: ['purchase_orders:read'], modules: ['purchase_orders'] });
    for (const id of [SCAN, REPARSE, NOT_SAVED, SKIP]) {
      expect(entry(id).audience).toEqual({ anyPermission: ['purchase_orders:manage'], modules: ['po_imports'] });
    }
    expect(entry(COUNTS).audience).toEqual({
      anyPermission: ['cycle_counts:read', 'stock:adjust'],
      modules: ['cycle_counts'],
    });
  });

  it('offers each reader only the entries the reader can use, and leads the key /api/version serves', () => {
    const nobody = viewer('viewer', [], []);
    const everything = viewer(
      'owner',
      ['purchase_orders:read', 'purchase_orders:manage', 'cycle_counts:read'],
      ['purchase_orders', 'po_imports', 'cycle_counts'],
    );
    expect(entryIdsFor(nobody)).toEqual([]);
    expect(entryIdsFor(everything)).toEqual([ORDER, SCAN, REPARSE, NOT_SAVED, SKIP, COUNTS]);
    expect(entryIdsFor(viewer('staff', ['purchase_orders:read'], ['purchase_orders']))).toEqual([ORDER]);
    expect(entryIdsFor(viewer('manager', ['purchase_orders:manage'], ['po_imports']))).toEqual([SCAN, REPARSE, NOT_SAVED, SKIP]);
    expect(entryIdsFor(viewer('staff', ['stock:adjust'], ['cycle_counts']))).toEqual([COUNTS]);
    expect(entryIdsFor(viewer('manager', ['purchase_orders:manage'], []))).toEqual([]);
    expect(visibleReleases(RELEASES, nobody).map((r) => r.id)).not.toContain(ID);
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe('phone-count-done-and-scan-way-back-2026-12');
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the purchase order lines and import re-parse release: the words', () => {
  it('says what a purchase order carries and says it matters only for very long orders, with no figure', () => {
    const e = entry(ORDER);
    expect(e.whatChanged).toContain('its PDF (the charges as well as the lines)');
    expect(e.whatChanged).toContain('Saving a draft keeps every line.');
    expect(e.whatChanged).toContain('shows an error instead of a shorter order');
    expect(e.whyItMatters).toBe('This only matters for very long orders; shorter ones look as before.');
  });

  it('quotes the scan warning word for word, with the 500-line limit and no phone warning', () => {
    const e = entry(SCAN);
    expect(e.whatChanged).toContain(
      '"Only the first 500 lines of this scan were kept. N more lines were read and left out, so this import is not the whole document. Add the rest another way, for example by scanning the remaining pages as a separate import."',
    );
    expect(e.howItAffectsYou).toContain('Scans made before this change show no warning.');
    expect(e.howItAffectsYou).toContain('The phone does not show the warning.');
  });

  it('describes the re-parse rule with the quoted sentence, and claims nothing about the lines', () => {
    const e = entry(REPARSE);
    expect(e.whatChanged).toContain('starts only from an import that is still open');
    expect(e.whatChanged).toContain(
      '"This import just changed (it may have been approved or cancelled). Reload it to see where it stands."',
    );
    expect(e.whatChanged).toContain('The import keeps its status and its purchase order.');
    expect(e.whatChanged).not.toMatch(/lines/);
  });

  it('quotes the not-saved sentence and says what happens if marking it failed fails too', () => {
    const e = entry(NOT_SAVED);
    expect(e.whatChanged).toContain(
      '"The file was read but the result could not be saved. Re-parse the import to try again."',
    );
    expect(e.whatChanged).toContain('the import stays on "parsing" and Re-parse is still offered on the web');
  });

  it('says what skipping and unskipping does, on the web', () => {
    const e = entry(SKIP);
    expect(e.whatChanged).toContain('On the web import review');
    expect(e.whatChanged).toContain('"Skip line N"');
    expect(e.whatChanged).toContain('"Line N has no mapped item."');
    expect(e.whatChanged).toContain('Only clearing the item picker takes the item off a line.');
  });

  it('states the phone count limits and what happens past them, and never says the count arrives whole', () => {
    const e = entry(COUNTS);
    expect(e.whatChanged).toContain('up to 5,000 lines for one count and 10,000 lines in one sync');
    expect(e.whatChanged).toContain('A count with more lines than that still reaches the phone with its first 1,000.');
    expect(e.whatChanged).not.toMatch(/\bwhole\b/);
    expect(e.howItAffectsYou).toContain('with no app update');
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
