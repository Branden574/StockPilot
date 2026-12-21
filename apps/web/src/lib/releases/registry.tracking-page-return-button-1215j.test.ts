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

/**
 * Added by whatsnew/tracking-page-return-button-2026-12 (2026-12-15): the release
 * `tracking-page-return-button-for-older-orders-2026-12` covers pull request #1230, live 2026-12-15T18:32:43Z: the
 * order tracking page shows the Request a return button on a completed order that had no return link before. It is
 * published at 2026-12-15T18:33:00Z, the first whole minute after it went live, and the Liquid Glass placeholder
 * takes the same minute.
 */
const ID = 'tracking-page-return-button-for-older-orders-2026-12';
const PREVIOUS = 'assign-delivery-list-skips-disabled-members-2026-12';
const ENTRY = 'tracking-page-shows-request-a-return-on-older-orders';
const AT = '2026-12-15T18:33:00Z';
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

describe('the tracking page return button release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the assign delivery list release, at its minute, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[12]!.id).toBe(ID);
    expect(RELEASES[13]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[13]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has the one improved entry in Returns, with the Returns link and no audience on the release', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'improved', 'Returns']]);
    expect(entry().link).toEqual({ href: '/dashboard/returns', label: 'Open Returns' });
    expect(rel().audience).toBeUndefined();
  });
});

describe('the tracking page return button release: who is told what', () => {
  it('gives the entry the audience of the neighbouring Returns link entry and offers it to nobody without it', () => {
    expect(entry().audience).toEqual({ anyPermission: ['returns:read', 'returns:manage'], modules: ['returns'] });
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([]);
    expect(entryIdsFor(viewer('staff', ['returns:read'], []))).toEqual([]);
    const reader = viewer('manager', ['returns:read'], ['returns']);
    expect(entryIdsFor(reader)).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('manager', ['returns:manage'], ['returns']))).toEqual([ENTRY]);
    expect(buildReleaseList(RELEASES, reader, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the tracking page return button release: the words', () => {
  it('quotes the line and the button as the page shows them, says where, when, who sees it, and that no email is sent', () => {
    const e = entry();
    expect(e.whatChanged).toContain('"Need to send something back?" with the "Request a return" button');
    expect(e.whatChanged).toContain("under the order's status details and above the Items list");
    expect(e.whatChanged).toContain('even when no return link had been made for it before');
    expect(e.whatChanged).toContain('your workspace uses Returns and at least one unit of the order was handed over');
    expect(e.howItAffectsYou).toContain('including people with no account');
    expect(e.howItAffectsYou).toContain('Staff see nothing different on their own screens, and no email is sent.');
  });

  it('says nothing internal: no token, function or automatic wording', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(token|function|automatic\w*|created|minted)\b/i);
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
