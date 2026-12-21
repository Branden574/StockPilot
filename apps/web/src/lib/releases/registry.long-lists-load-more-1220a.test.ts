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

/**
 * Added by docs/whats-new-long-lists-load-more (2026-12-20): the release
 * `long-lists-load-more-2026-12` covers the web change that reads an Items or Books list of more than 2,000 rows in
 * pages with "Showing N of M" and a "Load more" button. It is published at 2026-12-20T18:25:00Z
 * (the first whole minute after the web change went live), and the Liquid Glass placeholder takes the same minute. Web registry only.
 */
const ID = 'long-lists-load-more-2026-12';
const PREVIOUS = 'public-order-lists-and-rental-orders-2026-12';
const ENTRY = 'items-and-books-long-lists-load-more';
const AT = '2026-12-20T18:25:00Z';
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

describe('the long lists load more release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the public order lists release, at its minute, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[8]!.id).toBe(ID);
    expect(RELEASES[9]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(Date.parse(RELEASES[7]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[9]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has the one improved entry in Inventory, with no link, and the audience on the entry only', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'improved', 'Inventory']]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toEqual({ anyPermission: ['items:read'] });
    expect(entry().audience).not.toHaveProperty('modules');
    expect(rel().audience).toBeUndefined();
  });
});

describe('the long lists load more release: who is told what', () => {
  it('offers the entry to a reader who may read items, whatever modules they have, and to nobody else', () => {
    expect(entryIdsFor(viewer('manager', ['items:read'], []))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', ['items:read'], ['books']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', ['orders:request'], ['orders']))).toEqual([]);
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([]);
    expect(buildReleaseList(RELEASES, viewer('manager', ['items:read'], []), [], null).latestUnread?.id).toBe('phone-long-lists-and-adjustments-2026-12');
  });

  it('leaves the public order lists release as the newest notice for a reader who may not read items', () => {
    const v = viewer('manager', ['orders:approve'], ['orders']);
    expect(buildReleaseList(RELEASES, v, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the long lists load more release: the words', () => {
  it('names the lists, the size and the sorts the way the screen does', () => {
    const e = entry();
    expect(e.whatChanged).toContain('an Items or Books list of more than 2,000 rows');
    expect(e.whatChanged).toContain('sorted by Last updated, Name, SKU or On hand in either direction');
    expect(e.whatChanged).toContain('"Showing N of M" and a "Load more" button');
    expect(e.whatChanged).toContain('Each press of "Load more" adds the next rows below the ones shown');
    expect(rel().summary).toContain('"Showing N of M" and a "Load more" button');
  });

  it('quotes the sentences the screen shows, word for word', () => {
    const e = entry();
    expect(e.whatChanged).toContain('"That did not load. Try again."');
    expect(e.whatChanged).toContain('"This list changed while you were reading it. Start again from the top."');
    expect(e.whatChanged).toContain('"Start again from the top" button');
    expect(e.howItAffectsYou).toContain('groups are drawn only from the rows loaded so far, and that a group may gain more rows as you load more');
  });

  it('says what is unchanged and that the phone app is not changed', () => {
    const e = entry();
    expect(e.howItAffectsYou).toContain('Lists of 2,000 rows or fewer, and lists sorted by Created, keep their numbered pages.');
    expect(e.howItAffectsYou).toContain('Rows, filters, search and the value shown under the list read as before.');
    expect(e.howItAffectsYou).toContain('The phone app is not changed.');
  });

  it('describes the new behaviour only, and uses no internal term, id or production figure, no emoji, and never book as a quantity', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|function|migration|trigger|cursor|snapshot|Zendesk|cache|claim|used to|previously)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
    // "Books" is the page name; a book is never a recorded quantity.
    for (const text of texts()) expect(text.replace(/\bBooks\b/g, '')).not.toMatch(/\bbooks?\b/i);
  });
});
