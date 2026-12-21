import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';
import { REPORT_PDF_MAX_ROWS, reportPdfTooManyRowsText } from '../pdf/report-row-limit';
// Re-pinned by whatsnew/phone-count-done-and-scan-back
// Re-pinned by whatsnew/phone-long-counts
// Re-pinned by docs/whats-new-phone-lists-and-retry

/**
 * Added by docs/whats-new-report-pdfs (2026-12-21): the release `report-pdfs-faster-2026-12` covers the web change
 * (pull request #1259) after which report PDFs are made much faster, a report with more than 4,000 rows says it is
 * too long for one PDF instead of failing, and the Shrinkage and Reorder Planning pages show 100 rows a page. Its
 * minute 2026-12-21T07:23:00Z is the entry minute for the change, and the Liquid Glass placeholder takes the same
 * minute.
 */
const ID = 'report-pdfs-faster-2026-12';
const PREVIOUS = 'reports-count-every-row-2026-12';
const ENTRY = 'report-pdfs-faster-and-row-limit';
const AT = '2026-12-21T07:23:00Z';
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

describe('the report PDFs release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the reports count every row release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[4]!.id).toBe(ID);
    expect(RELEASES[5]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(Date.parse(RELEASES[3]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[5]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has one entry, with no link and no audience, and a summary that starts with the web', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'improved', 'Reports']]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toBeUndefined();
    expect(rel().audience).toBeUndefined();
    expect(rel().summary.startsWith('On the web: ')).toBe(true);
  });
});

describe('the report PDFs release: who is told what', () => {
  it('offers the entry to everyone who uses the web app, whatever their role, permissions or modules', () => {
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', ['items:read'], ['books']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('manager', ['orders:approve'], ['orders']))).toEqual([ENTRY]);
    expect(buildReleaseList(RELEASES, viewer('viewer', [], []), [], null).latestUnread?.id).toBe(ID);
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the report PDFs release: the words', () => {
  it('quotes the too-long sentence exactly as the code builds it, and the shorter one some reports show', () => {
    const long = reportPdfTooManyRowsText(4512, { shorterPeriod: true });
    expect(long).toBe('Too many rows for one PDF (4,512; the limit is 4,000). Choose a shorter period, or download the CSV instead.');
    expect(entry().whatChanged).toContain(`"${long}"`);
    expect(reportPdfTooManyRowsText(4512, { shorterPeriod: false })).toBe(
      'Too many rows for one PDF (4,512; the limit is 4,000). Download the CSV instead.',
    );
    expect(entry().whatChanged).toContain('"Download the CSV instead."');
  });

  it('states the limit the code states, and the 100 rows a page', () => {
    expect(REPORT_PDF_MAX_ROWS).toBe(4000);
    expect(entry().whatChanged).toContain('more than 4,000 rows');
    expect(entry().howItAffectsYou).toContain('more than 4,000 rows');
    expect(entry().whatChanged).toContain('Shrinkage & adjustments and Reorder Planning pages now show 100 rows a page');
  });

  it('says the CSV still holds every row and the totals still count every row', () => {
    expect(entry().howItAffectsYou).toContain('The CSV download still holds every row');
    expect(entry().howItAffectsYou).toContain('still count every row');
    expect(entry().whatToDo).toContain('No action needed.');
  });

  it('says no timing and uses no internal term, id or production figure, no emoji and no exclamation mark', () => {
    for (const text of texts()) {
      // The quoted sentence and the plain word "rows" are what the person sees, so they are allowed.
      const plain = text.replace(/"[^"]*"/g, '');
      expect(plain).not.toMatch(/\b(server|route|RLS|API|database|record|marker|token|session|migration|trigger|snapshot|Zendesk|cache|claim|paging|RPC|memory|seconds?|minutes?)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\d+\s*(s|ms|MB|GB)\b/);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>!]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toMatch(/\bbooks?\b/i);
    }
  });
});
