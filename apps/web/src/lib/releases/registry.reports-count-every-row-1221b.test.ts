import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';
// Re-pinned by whatsnew/phone-count-done-and-scan-back
// Re-pinned by whatsnew/phone-long-counts
// Re-pinned by docs/whats-new-phone-lists-and-retry
// Re-pinned by docs/whats-new-report-pdfs
import { bundleShortagesCutCopy } from '../reports/read-cut-copy';
import { movementsExportCutCopy } from '../movements-export-limit';

/**
 * Added by docs/whats-new-reports-count-every-row (2026-12-21): the release
 * `reports-count-every-row-2026-12` covers the web change (pull request #1258) after which the Bundle shortages
 * report counts every shortage event of the period, the Items and Books trend lines are filled in for every item,
 * and the Movements page says before Export CSV when the file will not hold every movement. Its minute
 * 2026-12-21T06:46:00Z is the first whole minute after the change went live at 2026-12-21T06:45:10Z, and the
 * Liquid Glass placeholder takes the same minute.
 */
const ID = 'reports-count-every-row-2026-12';
const PREVIOUS = 'item-forms-offer-your-charters-2026-12';
const ENTRIES = ['bundle-shortages-counts-every-event', 'items-trend-lines-for-every-item', 'movements-export-says-when-cut'];
const AT = '2026-12-21T06:46:00Z';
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

describe('the reports count every row release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the item forms release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[5]!.id).toBe(ID);
    expect(RELEASES[6]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(Date.parse(RELEASES[4]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[6]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has three entries, with no link and no audience, and a summary that starts with the web', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [ENTRIES[0], 'fixed', 'Reports'],
      [ENTRIES[1], 'fixed', 'Inventory'],
      [ENTRIES[2], 'improved', 'Movements'],
    ]);
    for (const e of rel().entries) {
      expect(e.link).toBeUndefined();
      expect(e.audience).toBeUndefined();
    }
    expect(rel().audience).toBeUndefined();
    expect(rel().summary.startsWith('On the web: ')).toBe(true);
  });
});

describe('the reports count every row release: who is told what', () => {
  it('offers every entry to everyone who uses the web app, whatever their role, permissions or modules', () => {
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual(ENTRIES);
    expect(entryIdsFor(viewer('staff', ['items:read'], ['books']))).toEqual(ENTRIES);
    expect(entryIdsFor(viewer('manager', ['orders:approve'], ['orders']))).toEqual(ENTRIES);
    expect(buildReleaseList(RELEASES, viewer('viewer', [], []), [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the reports count every row release: the words', () => {
  it('quotes the Bundle shortages sentence exactly as the code builds it, with the example numbers of the code tests', () => {
    const sentence = bundleShortagesCutCopy({ counted: 50000, total: 61200 })!;
    expect(sentence).toBe(
      'Only the most recent 50,000 of 61,200 shortage events in this period are counted, so the events and units short are lower than the real figures. Choose a shorter period to count every event.',
    );
    expect(entry(ENTRIES[0]!).whatChanged).toContain(`"${sentence}"`);
    expect(entry(ENTRIES[0]!).whatChanged).toContain('(the page, the CSV and the PDF)');
    expect(entry(ENTRIES[0]!).whyItMatters).toContain('with nothing said');
  });

  it('says the trend lines are filled in for every item on Items and Books, and that some showed a flat line before', () => {
    const e = entry(ENTRIES[1]!);
    expect(e.whatChanged).toContain('On Items and Books, the small trend line next to each item is now filled in for every item in a workspace with a lot of stock movement.');
    expect(e.whyItMatters).toContain('some items showed a flat line');
  });

  it('quotes the Movements sentence exactly as the code builds it, with the limit the code states', () => {
    const sentence = movementsExportCutCopy(12948)!;
    expect(sentence).toBe(
      'Export CSV holds the newest 10,000 of the 12,948 movements that match. The last line of the file says how many were left out.',
    );
    expect(entry(ENTRIES[2]!).whatChanged).toContain(`"${sentence}"`);
    expect(entry(ENTRIES[2]!).howItAffectsYou).toContain('more than 10,000 movements');
  });

  it('says plainly that most workspaces see no difference today, and that no action is needed', () => {
    for (const e of rel().entries) {
      expect(e.howItAffectsYou).toContain('Most workspaces see no difference today.');
      expect(e.whatToDo).toContain('No action needed.');
    }
  });

  it('uses no internal term, id or production figure, no emoji, and never the word book except as the name of the Books screen', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|record|marker|token|session|migration|trigger|snapshot|Zendesk|cache|claim|rows?|paging|RPC)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text.replace(/\bItems and Books\b/g, '')).not.toMatch(/\bbooks?\b/i);
    }
  });
});
