import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';

/**
 * Added by whatsnew/assign-delivery-list-2026-12 (2026-12-15): the release
 * `assign-delivery-list-skips-disabled-members-2026-12` covers pull request #1229, live 2026-12-15T17:55:31Z: the
 * Assign delivery list, on the web and in the phone app (which reads the same list, so no phone update was needed),
 * no longer offers a member whose account is disabled. It is published at 2026-12-15T17:56:00Z, the first whole
 * minute after it went live, and the Liquid Glass placeholder takes the same minute.
 */
const ID = 'assign-delivery-list-skips-disabled-members-2026-12';
const PREVIOUS = 'phone-order-load-error-try-again-2026-12';
const ENTRY = 'assign-delivery-list-skips-disabled-members';
const AT = '2026-12-15T17:56:00Z';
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

describe('the assign delivery list release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the phone order load message release, at its minute, and the registry validates', () => {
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

  it('has the one fixed entry, with no link, no audience on the release, and no phone-update summary form', () => {
    expect(rel().entries.map((e) => [e.id, e.category, e.area])).toEqual([[ENTRY, 'fixed', 'Orders']]);
    expect(entry().link).toBeUndefined();
    expect(rel().audience).toBeUndefined();
    expect(rel().summary).not.toContain('version 1.5.0');
  });
});

describe('the assign delivery list release: who is told what', () => {
  it('gives the entry the gate of the dialog and of the phone list, and offers it to nobody without it', () => {
    expect(entry().audience).toEqual({ anyPermission: ['orders:assign_delivery'], modules: ['orders'] });
    expect(entryIdsFor(viewer('viewer', [], []))).toEqual([]);
    expect(entryIdsFor(viewer('staff', ['orders:assign_delivery'], []))).toEqual([]);
    const assigner = viewer('manager', ['orders:assign_delivery'], ['orders']);
    expect(entryIdsFor(assigner)).toEqual([ENTRY]);
    expect(buildReleaseList(RELEASES, assigner, [], null).latestUnread?.id).toBe(ID);
    expect(registryFingerprint(RELEASES).startsWith(`${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the assign delivery list release: the words', () => {
  it('says what the list does now, quotes the old refusal, and says it applies on the web and in the phone app', () => {
    const e = entry();
    expect(e.whatChanged).toContain('on the web order page and in the phone app');
    expect(e.whatChanged).toContain('a member whose account is disabled');
    expect(e.whatChanged).toContain('"That user is not an active member of this organization."');
    expect(e.howItAffectsYou).toBe('The phone app shows the same shorter list, and it needs no update.');
  });

  it('says nothing internal: no act-as, schedule or organization wording beyond the quoted refusal', () => {
    for (const text of texts()) {
      expect(text).not.toMatch(/\b(act-as|seat|schedule|impersonat\w*)\b/i);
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
