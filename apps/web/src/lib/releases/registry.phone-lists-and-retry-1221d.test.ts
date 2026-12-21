import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';
// Re-pinned by whatsnew/phone-count-done-and-scan-back
// Re-pinned by whatsnew/phone-long-counts

/**
 * Added by docs/whats-new-phone-lists-and-retry (2026-12-21): the release
 * `phone-long-lists-and-adjustments-2026-12` covers two phone changes. The Items and Books lists no longer stop at
 * 1,000 rows (a long list shows "Showing N of M" and a "Load more" button), and a quick stock adjustment saved
 * without a connection is applied exactly once. Its minute 2026-12-21T10:51:00Z is the first whole minute after the
 * phone update was served; the Liquid Glass placeholder takes the same minute.
 */
const ID = 'phone-long-lists-and-adjustments-2026-12';
const PREVIOUS = 'report-pdfs-faster-2026-12';
const LISTS = 'phone-long-lists-load-more';
const ADJUST = 'phone-adjustment-applied-once';
const AT = '2026-12-21T10:51:00Z';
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
const mobile = (path: string) => readFileSync(resolve(__dirname, `../../../../mobile/${path}`), 'utf8');

describe('the phone lists and adjustments release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the report PDFs release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[3]!.id).toBe(ID);
    expect(RELEASES[4]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(Date.parse(RELEASES[2]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[4]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has the two improved entries in order, with no link, the audience of each screen, and the phone form of summary', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [LISTS, 'improved', 'Items and Books'],
      [ADJUST, 'improved', 'Inventory'],
    ]);
    expect(entry(LISTS).link).toBeUndefined();
    expect(entry(ADJUST).link).toBeUndefined();
    expect(entry(LISTS).audience).toEqual({ anyPermission: ['items:read'] });
    expect(entry(ADJUST).audience).toEqual({ anyPermission: ['stock:adjust'] });
    expect(rel().audience).toBeUndefined();
    expect(
      rel().summary.startsWith(
        'In the iPhone app, version 1.5.0 and later (people on an older version get it after updating from the App Store), ',
      ),
    ).toBe(true);
  });
});

describe('the phone lists and adjustments release: who is told what', () => {
  it('offers the lists entry to a reader of items and the adjustment entry to a reader who may adjust stock', () => {
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([]);
    expect(entryIdsFor(viewer('staff', ['items:read'], ['books']))).toEqual([LISTS]);
    expect(entryIdsFor(viewer('staff', ['stock:adjust'], []))).toEqual([ADJUST]);
    expect(entryIdsFor(viewer('manager', ['items:read', 'stock:adjust'], []))).toEqual([LISTS, ADJUST]);
    expect(entryIdsFor(viewer('manager', ['orders:approve'], ['orders']))).toEqual([]);
  });

  it('is the newest unread notice for a reader it reaches, and leaves the report PDFs release newest for one it does not', () => {
    expect(buildReleaseList(RELEASES, viewer('staff', ['items:read'], []), [], null).latestUnread?.id).toBe(ID);
    expect(buildReleaseList(RELEASES, viewer('staff', ['stock:adjust'], []), [], null).latestUnread?.id).toBe(ID);
    expect(buildReleaseList(RELEASES, viewer('viewer', [], []), [], null).latestUnread?.id).toBe(PREVIOUS);
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the phone lists and adjustments release: the words', () => {
  it('says a list of more than 1,000 rows shows Showing N of M and a Load more button, and lists of 1,000 rows or fewer are the same', () => {
    const e = entry(LISTS);
    expect(e.whatChanged).toContain('no longer stop at 1,000 rows');
    expect(e.whatChanged).toContain('A list of more than 1,000 rows now ends with a line such as "Showing 60 of 3,100" and a "Load more" button.');
    expect(e.howItAffectsYou).toContain('Lists of 1,000 rows or fewer look the same as before.');
  });

  it('quotes the sentences of the phone exactly as the phone has them', () => {
    const paged = mobile('src/lib/inventory-paged-read.ts');
    const e = entry(LISTS);
    for (const sentence of [
      'Load more',
      'Try again',
      'That did not load. Try again.',
      'This list changed while you were reading it. Start again from the top.',
      'Start again from the top',
    ]) {
      expect(paged).toContain(`'${sentence}'`);
      expect(e.whatChanged).toContain(`"${sentence}"`);
    }
    // the count line is built as "Showing N of M", with the numbers grouped by commas
    expect(paged).toContain('`Showing ${shown.toLocaleString(\'en-US\')} of ${total.toLocaleString(\'en-US\')}`');
    // the footer shows the sentences and the buttons of the entry
    const footer = mobile('src/components/paged-footer.tsx');
    expect(footer).toContain('PAGED_SENTENCES.changed');
    expect(footer).toContain('PAGED_SENTENCES.startAgain');
  });

  it('says a stock adjustment saved without a connection is applied exactly once, and that Not confirmed is now rare', () => {
    const e = entry(ADJUST);
    expect(e.whatChanged).toContain('applied exactly once, even if the connection drops while it is being sent');
    expect(e.whatChanged).toContain('Before, such a change could be marked "Not confirmed"');
    expect(e.whatChanged).toContain('Now the phone checks whether the change was applied and finishes the job itself.');
    expect(e.howItAffectsYou).toContain('You see "Not confirmed" only in rare cases, when the phone cannot be sure the change was saved.');
  });

  it('quotes the Not confirmed advice and the long count sentence as the phone has them', () => {
    const operation = mobile('src/lib/adjust-operation.ts');
    const outbox = mobile('src/lib/adjust-outbox.ts');
    const cut = mobile('src/lib/lines-cut.ts');
    const header = mobile('src/lib/cycle-count-header.ts');
    const e = entry(ADJUST);
    const advice = 'Check the item’s on-hand quantity and history, and adjust again only if the change is missing.';
    expect(operation).toContain(`'${advice}'`);
    expect(e.howItAffectsYou).toContain(`"${advice}"`);
    expect(outbox).toContain("'Not confirmed: '");
    // the count sentence: partialCountSentence builds it, and the header puts it after the counted figure
    expect(cut).toContain('`This count has ${formatLineCount(total)} lines; this phone has ${formatLineCount(stored)} of them.`');
    expect(header).toContain('counted. ${partial}');
    expect(e.whatChanged).toContain('"This count has 5,100 lines; this phone has 1,000 of them."');
  });

  it('uses no internal term, id or production figure, no emoji, no exclamation mark, and never the word book for a quantity', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|record|marker|token|session|migration|trigger|snapshot|cursor|idempotency|operation id|Zendesk|cache|claim)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>!]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      // "Books" is the name of a screen; the recorded quantity is never called a book quantity
      expect(text).not.toMatch(/\bbook (quantity|stock|count|figure)/i);
    }
  });
});
