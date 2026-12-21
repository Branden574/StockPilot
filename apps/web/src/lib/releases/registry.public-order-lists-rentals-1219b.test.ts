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

/**
 * Added by docs/whats-new-public-order-lists-rentals (2026-12-19): the release
 * `public-order-lists-and-rental-orders-2026-12` covers pull requests #1245 and #1246, live 2026-12-19T18:23:53Z and
 * 2026-12-19T18:31:02Z: the item lists of public order pages leave out kits and rental items, and an order with a rental
 * item cannot be approved or given a pick slip. It is published at 2026-12-19T18:32:00Z and the Liquid Glass placeholder
 * takes the same minute. Web registry only.
 */
const ID = 'public-order-lists-and-rental-orders-2026-12';
const PREVIOUS = 'purchase-order-received-line-by-line-2026-12';
const ENTRY = 'public-order-lists-and-orders-with-rental-items';
const AT = '2026-12-19T18:32:00Z';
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

describe('the public order lists and rental items release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the purchase order status release, at its minute, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[9]!.id).toBe(ID);
    expect(RELEASES[10]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[10]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has the one improved entry in Orders, with no link, and the audience on the entry only', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'improved', 'Orders']]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toEqual({ anyPermission: ['orders:approve', 'public_links:manage'] });
    expect(rel().audience).toBeUndefined();
  });
});

describe('the public order lists and rental items release: who is told what', () => {
  it('offers the entry to a reader who may approve orders or manage public links, and to nobody else', () => {
    expect(entryIdsFor(viewer('manager', ['orders:approve'], ['orders']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('manager', ['public_links:manage'], []))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', ['orders:request'], ['orders']))).toEqual([]);
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([]);
    expect(buildReleaseList(RELEASES, viewer('manager', ['orders:approve'], ['orders']), [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the public order lists and rental items release: the words', () => {
  it('says the public order lists leave out kits and rental items', () => {
    const e = entry();
    expect(e.whatChanged).toContain('The item lists on public order pages no longer include kits or rental items.');
    expect(rel().summary).toContain('no longer include kits or rental items');
    expect(e.howItAffectsYou).toContain('Public order pages list neither kits nor rental items.');
  });

  it('says an order with a rental item cannot be approved or given a pick slip, and quotes the message the app shows', () => {
    const e = entry();
    expect(e.whatChanged).toContain('An order that contains a rental item cannot be approved or given a pick slip.');
    expect(e.whatChanged).toContain('"is a rental item and can\'t be on an order. Remove it from the order, then try again."');
    expect(e.whatChanged).not.toContain('An order with a rental item cannot be approved.');
    expect(e.whatToDo).toContain('remove that item from the order and approve again');
    expect(e.howItAffectsYou).toContain('is refused for everyone while the order has a rental item');
    expect(rel().summary).toContain('cannot be approved or given a pick slip');
  });

  it('describes the new rule only, and uses no internal term, id or production figure, no emoji, and never the word book', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|function|migration|trigger|books?|snapshot|Zendesk|cache|claim|before|used to|previously|no longer could)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
