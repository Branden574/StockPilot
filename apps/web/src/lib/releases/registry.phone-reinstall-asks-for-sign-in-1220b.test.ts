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

/**
 * Added by docs/whats-new-phone-reinstall-sign-in (2026-12-20): the release
 * `phone-reinstall-asks-for-sign-in-2026-12` covers the phone change after which an app that is deleted and
 * installed again asks you to sign in, and a phone that has not opened StockPilot since before the mid-December
 * update is asked once. Its minute 2026-12-20T20:52:00Z is the first whole minute after the phone update went live
 * at 2026-12-20T20:51:55Z (pull request #1253), and the Liquid Glass placeholder takes the same minute.
 */
const ID = 'phone-reinstall-asks-for-sign-in-2026-12';
const PREVIOUS = 'long-lists-load-more-2026-12';
const ENTRY = 'phone-reinstall-asks-for-sign-in';
const AT = '2026-12-20T20:52:00Z';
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

describe('the phone reinstall sign-in release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the long lists release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[7]!.id).toBe(ID);
    expect(RELEASES[8]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(Date.parse(RELEASES[6]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[8]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has the one improved entry in Security, with no link, no audience, and the phone form of summary', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'improved', 'Security']]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toBeUndefined();
    expect(rel().audience).toBeUndefined();
    expect(rel().summary.startsWith('In the iPhone app, version 1.5.0 and later (people on an older version get it after updating from the App Store), ')).toBe(true);
  });
});

describe('the phone reinstall sign-in release: who is told what', () => {
  it('offers the entry to everyone who uses the app, whatever their role, permissions or modules', () => {
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', ['items:read'], ['books']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('manager', ['orders:approve'], ['orders']))).toEqual([ENTRY]);
    expect(buildReleaseList(RELEASES, viewer('viewer', [], []), [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the phone reinstall sign-in release: the words', () => {
  it('says a deleted and installed again app asks you to sign in, and a phone that missed the mid-December update is asked once', () => {
    const e = entry();
    expect(e.whatChanged).toContain('after StockPilot is deleted from the phone and installed again, the app now asks you to sign in');
    expect(e.whatChanged).toContain('A phone that has not opened StockPilot since before the mid-December update is asked to sign in once.');
    expect(rel().summary).toContain('after you delete StockPilot and install it again, the app asks you to sign in');
  });

  it('says the workspace choice is kept, a normal start is unchanged, and to sign in as usual', () => {
    const e = entry();
    expect(e.howItAffectsYou).toContain('Your workspace choice is kept.');
    expect(e.howItAffectsYou).toContain('A normal start, with no delete in between, is unchanged: you stay signed in.');
    expect(e.whatToDo).toBe('Sign in as usual.');
  });

  it('uses no internal term, id or production figure, no emoji, and never the word book', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|record|marker|token|session|migration|trigger|snapshot|Zendesk|cache|claim)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toMatch(/\bbooks?\b/i);
    }
  });
});
