import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-audit-and-refusals (2026-12-03): the clearer refusals
 * and audit details release is published at the top, directly below the Liquid
 * Glass draft and above the Admin screens release. It has four improved entries
 * for every member (no audience, no link): who can make a change that Settings
 * refuses, the audit log rows for customer, request page and warehouse request
 * edits, the tool and result the audit log shows for the AI Assistant, and the
 * kit note when Bundles is off.
 */
const ID = 'clearer-refusals-and-audit-details-2026-12';
const ADMIN_ID = 'admin-screens-follow-permissions-2026-12';
const AT = '2026-12-03T09:25:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the clearer refusals and audit details release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the Admin screens release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[19]?.id).toBe(ID);
    expect(RELEASES[20]?.id).toBe(ADMIN_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    // Re-pinned by docs/whats-new-phone-sync-label (2026-12-03; was: AT): the phone sync label release is published directly below the draft, so the placeholder takes its minute, 2026-12-03T10:35:00Z.
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-07T06:20:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === ADMIN_ID)!.publishedAt),
    );
  });

  it('has four improved entries for every member, with no audience and no link', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['settings-refusals-say-who-can', 'improved', 'Settings'],
      ['audit-log-more-edits-recorded', 'improved', 'Audit log'],
      ['audit-log-ai-assistant-tool-and-result', 'improved', 'Audit log'],
      ['schedule-kit-while-bundles-off', 'improved', 'Schedule'],
    ]);
    for (const entry of release().entries) {
      expect(entry.audience).toBeUndefined();
      expect(entry.link).toBeUndefined();
    }
  });

  it('says what changed in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'the message now says who can make it, instead of \\"internal error\\" or \\"not found\\"',
      'adding or archiving bins, deleting unit conversions and vendor item mappings',
      "changing a member's charters, the request page message, and which warehouses take requests",
      'Editing a customer account, the request page message and the warehouse request switch are now recorded in the audit log',
      'Notes and message text are never stored in the log, only that they changed',
      'which tool was used and whether it was Done, Not done or Failed',
      'while Bundles is turned off now saves the completion and does not hand the kit out',
      'The event page says so beforehand',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no recorded-quantity word, no exclamation marks, no phone, no security talk', () => {
    const text = JSON.stringify(release()).toLowerCase();
    for (const word of ['book', '!', 'phone', 'secur', 'attack', 'bypass', 'vulnerab', 'exploit']) {
      expect(text, word).not.toContain(word);
    }
  });
});
