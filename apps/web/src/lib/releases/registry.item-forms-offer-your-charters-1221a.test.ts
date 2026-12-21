import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';
// Re-pinned by whatsnew/phone-count-done-and-scan-back
// Re-pinned by whatsnew/phone-long-counts
// Re-pinned by docs/whats-new-phone-lists-and-retry
// Re-pinned by docs/whats-new-report-pdfs
// Re-pinned by docs/whats-new-reports-count-every-row

/**
 * Added by docs/whats-new-charter-lists (2026-12-21): the release
 * `item-forms-offer-your-charters-2026-12` covers the web and phone change (pull request #1255) after which the
 * charter list on item forms offers only the charters a member works in. Its minute 2026-12-21T00:14:00Z is the
 * first whole minute after the phone update went live at 2026-12-21T00:13:52Z, and the Liquid Glass placeholder
 * takes the same minute.
 */
const ID = 'item-forms-offer-your-charters-2026-12';
const PREVIOUS = 'phone-reinstall-asks-for-sign-in-2026-12';
const ENTRY = 'item-forms-offer-your-charters';
const AT = '2026-12-21T00:14:00Z';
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

describe('the item forms charter lists release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the phone reinstall release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[6]!.id).toBe(ID);
    expect(RELEASES[7]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(Date.parse(RELEASES[5]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[7]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has the one improved entry in Inventory, with no link, no audience, and the web-and-phone form of summary', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'improved', 'Inventory']]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toBeUndefined();
    expect(rel().audience).toBeUndefined();
    expect(rel().summary.startsWith('On the web and in the iPhone app, version 1.5.0 and later (people on an older version get it after updating from the App Store), ')).toBe(true);
  });
});

describe('the item forms charter lists release: who is told what', () => {
  it('offers the entry to everyone who uses the app, whatever their role, permissions or modules', () => {
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', ['items:read'], ['books']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('manager', ['orders:approve'], ['orders']))).toEqual([ENTRY]);
    expect(buildReleaseList(RELEASES, viewer('viewer', [], []), [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the item forms charter lists release: the words', () => {
  it('says the charter list offers only the charters you work in, where, and what the phone says when none is offered', () => {
    const e = entry();
    expect(e.whatChanged).toContain('the charter list now offers only the charters you work in');
    expect(e.whatChanged).toContain('Items (new and edit), Books (new, edit and import), a new Rentals item');
    expect(e.whatChanged).toContain('purchase order import');
    expect(e.whatChanged).toContain('"No charters you work in here."');
    expect(rel().summary).toContain('the charter list offers only the charters you work in');
  });

  it('says who sees the same lists as before, that Generic is still offered, and that no action is needed', () => {
    const e = entry();
    expect(e.howItAffectsYou).toContain('Owners, admins, managers and members assigned to a whole warehouse see the same lists as before.');
    expect(e.howItAffectsYou).toContain('Generic (no charter) is still offered');
    expect(e.whatToDo).toContain('No action needed.');
  });

  it('uses no internal term, id or production figure, no emoji, and never the word book except as the name of the Books screen', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|record|marker|token|session|migration|trigger|snapshot|Zendesk|cache|claim)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text.replace(/\bBooks \(new, edit and import\)/g, '')).not.toMatch(/\bbooks?\b/i);
    }
  });
});
