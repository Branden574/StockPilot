import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';

/**
 * Added by whatsnew/phone-count-done-and-scan-back (2026-12-21): the release `phone-count-done-and-scan-way-back-2026-12`
 * covers two phone changes on a cycle count. The number keyboard on a count box has a Done button above it, and the
 * Scan and AI Scan screens have a Done button when camera access is off or has not been asked for yet. Its minute is
 * published at the first whole minute after the phone update went live; the Liquid Glass draft in registry.ts takes
 * the same minute.
 */
const ID = 'phone-count-done-and-scan-way-back-2026-12';
const PREVIOUS = 'phone-long-counts-open-quickly-2026-12';
const BOX = 'phone-count-box-done-button';
const SCAN = 'phone-scan-camera-off-done';
const AT = '2026-12-21T20:59:00Z';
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

describe('the phone count Done button release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the long cycle counts release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]!.id).toBe(ID);
    expect(RELEASES[2]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(rel().publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[2]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('has one improved entry and one fixed entry, with no link, both for a reader who may work a cycle count', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [BOX, 'improved', 'Cycle counts'],
      [SCAN, 'fixed', 'Cycle counts'],
    ]);
    for (const e of rel().entries) {
      expect(e.link).toBeUndefined();
      expect(e.audience).toEqual({ anyPermission: ['cycle_counts:read', 'stock:adjust'], modules: ['cycle_counts'] });
    }
    expect(rel().audience).toBeUndefined();
  });
});

describe('the phone count Done button release: who is told what', () => {
  it('offers both entries to a reader who may work a count with Cycle counts on, and to nobody else', () => {
    expect(entryIdsFor(viewer('staff', ['stock:adjust'], ['cycle_counts']))).toEqual([BOX, SCAN]);
    expect(entryIdsFor(viewer('staff', ['cycle_counts:read'], ['cycle_counts']))).toEqual([BOX, SCAN]);
    expect(entryIdsFor(viewer('staff', ['stock:adjust'], []))).toEqual([]);
    expect(entryIdsFor(viewer('manager', ['items:read'], ['cycle_counts']))).toEqual([]);
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([]);
  });

  it('is the newest unread notice for a reader it reaches, and leaves the phone lists release newest for one it does not', () => {
    expect(buildReleaseList(RELEASES, viewer('staff', ['stock:adjust'], ['cycle_counts']), [], null).latestUnread?.id).toBe(ID);
    expect(buildReleaseList(RELEASES, viewer('staff', ['items:read'], []), [], null).latestUnread?.id).toBe(
      'phone-long-lists-and-adjustments-2026-12',
    );
  });

  it('leads the key the version route serves', () => {
    expect(registryFingerprint(RELEASES).startsWith(`${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the phone count Done button release: the words', () => {
  it('says the keyboard has a Done button, and Scan has a way back when the camera is off', () => {
    expect(rel().title).toBe('A Done button on the count keyboard, and a way back from Scan when the camera is off');
    expect(entry(BOX).whatChanged).toContain('a Done button now sits above the number keyboard');
    expect(entry(BOX).howItAffectsYou).toContain('What you typed stays and is saved as before.');
    expect(entry(SCAN).whatChanged).toContain('the Scan and AI Scan screens now show a Done button');
    expect(entry(SCAN).howItAffectsYou).toContain('Open Settings');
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
