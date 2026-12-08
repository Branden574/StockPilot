import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-b84 (2026-12-06): the AI Assistant chat on screen release (B84, #448) is
 * published at the top, directly below the Liquid Glass draft and above the list limits release.
 */
const ID = 'ai-assistant-chat-on-screen-2026-11';
const LIMITS_ID = 'web-list-limits-2026-12';
const AT = '2026-12-06T04:14:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the AI Assistant chat on screen release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the list limits release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by docs/whats-new-email-change-1206 (2026-12-06; was: RELEASES[3] and RELEASES[4]): the email changes started in StockPilot release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned again by docs/whats-new-email-change-1206 (2026-12-06): the phone delete account release is published at the top too.
    expect(RELEASES[10]?.id).toBe(ID);
    expect(RELEASES[11]?.id).toBe(LIMITS_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated a whole minute in the past, after the release below it, and the Liquid Glass placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    expect(release().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    // Re-pinned by docs/whats-new-email-change-1206 (2026-12-06; was: AT): the Liquid Glass placeholder now takes the email changes started in StockPilot release's minute.
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-08T03:50:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === LIMITS_ID)!.publishedAt),
    );
  });

  it('has its one fixed entry for the AI Assistant, for people who can open it', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['ai-assistant-next-message-chat-on-screen', 'fixed', 'AI Assistant'],
    ]);
    expect(release().entries[0]!.audience).toEqual({
      anyPermission: ['items:update'],
      modules: ['ai'],
    });
    expect(release().entries[0]!.link).toBeUndefined();
  });

  it('uses no angle brackets and says what to do', () => {
    for (const e of release().entries) {
      for (const t of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) {
        expect(t, e.id).not.toMatch(/[<>]/);
      }
      expect(e.whatToDo.length, e.id).toBeGreaterThan(8);
    }
    expect(release().summary).not.toMatch(/[<>]/);
  });
});
