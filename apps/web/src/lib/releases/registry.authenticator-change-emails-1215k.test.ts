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

/**
 * Added by whatsnew/authenticator-change-emails (2026-12-15): the release
 * `authenticator-changes-are-emailed-2026-12` covers pull request #1237, live 2026-12-15T21:56Z: a person is emailed
 * when an authenticator is added to or removed from their account, and the owners and admins of the organization are
 * told when an added one has no record of its own set-up. It is published at 2026-12-15T21:56:00Z and the Liquid Glass
 * placeholder takes the same minute. Web registry only.
 */
const ID = 'authenticator-changes-are-emailed-2026-12';
const PREVIOUS = 'tracking-page-return-button-for-older-orders-2026-12';
const ENTRY = 'authenticator-changes-are-emailed';
const AT = '2026-12-15T21:56:00Z';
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

describe('the authenticator change emails release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the tracking page return button release, at its minute, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[11]!.id).toBe(ID);
    expect(RELEASES[12]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[12]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has the one new entry in Security, with no link and no audience on the release or the entry', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'new', 'Security']]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toBeUndefined();
    expect(rel().audience).toBeUndefined();
  });
});

describe('the authenticator change emails release: who is told what', () => {
  it('offers the entry to every reader, first, and leads the key the version route serves', () => {
    for (const v of [
      viewer('viewer', [], []),
      viewer('staff', [], []),
      viewer('manager', [], []),
      viewer('admin', [], []),
      viewer('owner', [], []),
    ]) {
      expect(entryIdsFor(v)).toEqual([ENTRY]);
      expect(buildReleaseList(RELEASES, v, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    }
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the authenticator change emails release: the words', () => {
  it('says when, what the email holds, the quoted line, and that it has no sign-in link', () => {
    const e = entry();
    expect(e.title).toBe('You are emailed when an authenticator is added to or removed from your account');
    expect(e.whatChanged).toContain('within about 15 minutes');
    expect(e.whatChanged).toContain('shown in UTC');
    expect(e.whatChanged).toContain('and the kind, for example an authenticator app.');
    expect(e.whatChanged).toContain('It has no sign-in link');
    expect(e.whatChanged).toContain('"If this was not you, contact your administrator or StockPilot support right away."');
  });

  it('says the owners and admins get a notice and an email when an added authenticator has no record of its own set-up', () => {
    const e = entry();
    expect(e.whatChanged).toContain(
      "When an authenticator is added to a member's account and StockPilot has no record of its own set-up for it, the owners and admins of the organization get a notice and an email",
    );
    expect(e.howItAffectsYou).toContain('Owners and admins also get the notice for members of their organization.');
    expect(e.howItAffectsYou).toContain('works as before');
  });

  it('never says a passkey set-up sends this email, and says nothing internal', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/passkey/i);
      expect(text).not.toMatch(/\b(trigger|cron|job|audit|marker|recorder|bridge|factor|table|row)\b/i);
    }
  });

  it('uses no internal term, id or production figure, no emoji, and never the word book', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|books?|snapshot|Zendesk|cache|claim)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
