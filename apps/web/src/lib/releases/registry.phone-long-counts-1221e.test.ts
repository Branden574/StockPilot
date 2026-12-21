import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';
// Re-pinned by whatsnew/phone-count-done-and-scan-back

/**
 * Added by whatsnew/phone-long-counts (2026-12-21): the release `phone-long-counts-open-quickly-2026-12` covers one
 * phone change. A cycle count with hundreds or thousands of lines opens right away on the phone, and typing a count
 * keeps up on a long list. Its minute 2026-12-21T17:22:00Z is the first whole minute after the phone update went
 * live; the Liquid Glass placeholder in registry.ts takes the same minute.
 */
const ID = 'phone-long-counts-open-quickly-2026-12';
const PREVIOUS = 'phone-long-lists-and-adjustments-2026-12';
const NEWER = 'phone-count-done-and-scan-way-back-2026-12';
const ENTRY = 'phone-long-counts-open-quickly';
const AT = '2026-12-21T17:22:00Z';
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

describe('the phone long cycle counts release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the phone lists release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]!.id).toBe(NEWER);
    expect(RELEASES[2]!.id).toBe(ID);
    expect(RELEASES[3]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(Date.parse(RELEASES[1]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[3]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has one improved entry, with no link, for a reader who may work a cycle count', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'improved', 'Cycle counts']]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toEqual({ anyPermission: ['cycle_counts:read', 'stock:adjust'], modules: ['cycle_counts'] });
    expect(rel().audience).toBeUndefined();
  });
});

describe('the phone long cycle counts release: who is told what', () => {
  it('offers the entry to a reader who may work a count with Cycle counts on, and to nobody else', () => {
    expect(entryIdsFor(viewer('staff', ['stock:adjust'], ['cycle_counts']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', ['cycle_counts:read'], ['cycle_counts']))).toEqual([ENTRY]);
    expect(entryIdsFor(viewer('staff', ['stock:adjust'], []))).toEqual([]);
    expect(entryIdsFor(viewer('manager', ['items:read'], ['cycle_counts']))).toEqual([]);
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([]);
  });

  it('is the newest unread notice for a reader it reaches once the newer count keyboard release is read, and leaves the phone lists release newest for one it does not', () => {
    const newerRead = { release_id: NEWER, revision: 1, dismissed_at: null, opened_at: '2026-12-21T20:59:00Z', read_at: '2026-12-21T20:59:00Z' };
    expect(buildReleaseList(RELEASES, viewer('staff', ['stock:adjust'], ['cycle_counts']), [], null).latestUnread?.id).toBe(NEWER);
    expect(buildReleaseList(RELEASES, viewer('staff', ['stock:adjust'], ['cycle_counts']), [newerRead], null).latestUnread?.id).toBe(ID);
    expect(buildReleaseList(RELEASES, viewer('staff', ['items:read'], []), [], null).latestUnread?.id).toBe(PREVIOUS);
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`${NEWER}@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the phone long cycle counts release: the words', () => {
  it('says a long count opens right away, typing keeps up, and nothing else about counting changed', () => {
    expect(rel().title).toBe('Long cycle counts open quickly on the phone');
    expect(entry().title).toBe('Long cycle counts open quickly on the phone');
    expect(entry().whatChanged).toContain('A cycle count with hundreds or thousands of lines now opens right away on the phone');
    expect(entry().whatChanged).toContain('typing a count keeps up with you on a long list');
    expect(entry().howItAffectsYou).toContain('Nothing else about counting changed.');
  });

  it('uses no internal term, id, figure in seconds or production figure, no emoji, no exclamation mark, and never the word book for a quantity', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(server|route|RLS|API|database|record|marker|token|session|migration|trigger|snapshot|cursor|cache|claim)\b/i);
      expect(text).not.toMatch(/#\d{3,}/);
      expect(text).not.toMatch(/\d+\s*(seconds?|secs?|ms|milliseconds?)\b/i);
      expect(text).not.toMatch(/\bwe\b/i);
      expect(text).not.toMatch(/[<>!]/);
      expect(text).not.toMatch(/\bClaude|Anthropic|Co-Authored|Generated with/i);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toMatch(/\bbook\b/i);
    }
  });
});
