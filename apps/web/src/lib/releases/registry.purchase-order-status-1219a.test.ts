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
// Re-pinned by docs/whats-new-public-order-lists-rentals (2026-12-19; was: RELEASES[0] published at the minute of the purchase order status release, the pinned positions of RELEASES from 1 up one number lower, and the fingerprint without the new web release): the published release public-order-lists-and-rental-orders-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so this release is one place lower, the placeholder takes the stand-in minute 2026-12-19T09:30:00Z, and a reader who may neither approve orders nor manage public links keeps this release as the newest notice. Nothing is loosened.

/**
 * Added by docs/whats-new-purchase-order-status (2026-12-19): the release
 * `purchase-order-received-line-by-line-2026-12` covers pull request #1243, live 2026-12-19T18:09:56Z: a purchase order's status
 * is decided line by line, so it shows as fully received only when every line is received in full, and as partially
 * received when any line is short. It is published at 2026-12-19T18:10:00Z. Web registry only.
 */
const ID = 'purchase-order-received-line-by-line-2026-12';
const PREVIOUS = 'authenticator-changes-are-emailed-2026-12';
const ENTRY = 'purchase-order-received-only-when-every-line-is';
const AT = '2026-12-19T18:10:00Z';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = () => rel().entries.find((e) => e.id === ENTRY)!;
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

describe('the purchase order status release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the authenticator change emails release, at its minute, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[10]!.id).toBe(ID);
    expect(RELEASES[11]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[11]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has the one fixed entry in Purchase orders, with no link, and the audience on the entry only', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'fixed', 'Purchase orders']]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toEqual({ anyPermission: ['purchase_orders:read'], modules: ['purchase_orders'] });
    expect(rel().audience).toBeUndefined();
  });
});

describe('the purchase order status release: who is told what', () => {
  it('offers the entry to a reader who may read purchase orders with the module on, and to nobody else', () => {
    expect(entryIdsFor(viewer('staff', ['purchase_orders:read'], ['purchase_orders']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('manager', ['purchase_orders:read'], ['purchase_orders']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', [], ['purchase_orders']))).toEqual([]);
    expect(entryIdsFor(viewer('staff', ['purchase_orders:read'], []))).toEqual([]);
    expect(buildReleaseList(RELEASES, viewer('staff', ['purchase_orders:read'], ['purchase_orders']), [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the purchase order status release: the words', () => {
  it('says the order is fully received only when every line is complete, and partially received when any line is short', () => {
    const e = entry();
    expect(e.title).toBe('A purchase order is fully received only when every line is complete');
    expect(e.whatChanged).toContain('decided line by line');
    expect(e.whatChanged).toContain('shows as fully received only when every line has been received in full');
    expect(e.whatChanged).toContain('If any line is still short, the order shows as partially received');
    expect(e.whatChanged).toContain('A line received over its ordered amount counts as complete.');
    expect(rel().summary).toContain('only when every one of its lines has been received in full');
  });

  it('says what stays as it was', () => {
    const e = entry();
    expect(e.howItAffectsYou).toContain('already fully received keeps that status until something is received or reversed on it');
    expect(e.howItAffectsYou).toContain('nothing received works as before');
  });

  it('uses no internal term, id or production figure, no emoji, and never the word book', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|function|migration|books?|snapshot|Zendesk|cache|claim|trigger|totals?)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
