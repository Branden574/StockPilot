import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-phone-followup (2026-12-04): the phone workspace and
 * sign-in release is published at the top, directly below the Liquid Glass draft and
 * above the phone rack choice release. It has five entries for everyone who uses the
 * phone app (no audience, no link): the message when you are in no workspace and the
 * pull down on Home that checks again, a disabled account signed out with the reason
 * shown, the app tour waiting for the connection, the clearer rack messages on the
 * pick screen, and the plain message when the connection drops while picking. It
 * says nothing about how anything could be misused.
 */
const ID = 'phone-workspace-and-sign-in-2026-12';
const PHONE_RACKS_ID = 'phone-rack-choice-2026-12';
const AT = '2026-12-04T17:45:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the phone workspace and sign-in release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the phone rack choice release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[11]?.id).toBe(ID);
    expect(RELEASES[12]?.id).toBe(PHONE_RACKS_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-07T04:12:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === PHONE_RACKS_ID)!.publishedAt),
    );
  });

  it('has five entries for everyone who uses the phone app, with no audience, no link and at most 600 characters changed', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['phone-no-workspace-message', 'improved', 'Workspaces'],
      ['phone-disabled-account-sign-in', 'improved', 'Sign-in'],
      ['phone-app-tour-waits-for-connection', 'fixed', 'App tour'],
      ['phone-pick-rack-messages', 'improved', 'Picking'],
      ['phone-pick-connection-message', 'improved', 'Picking'],
    ]);
    for (const entry of release().entries) {
      expect(entry.audience).toBeUndefined();
      expect(entry.link).toBeUndefined();
      expect(entry.whatChanged.length).toBeLessThanOrEqual(600);
    }
  });

  it('says what changed in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'You\'re not in a workspace right now. Ask an admin to add you, then pull down to refresh.',
      'Pulling down on Home now also checks your workspaces again',
      'a workspace you were added back to returns without signing out',
      'the phone signs you out and the sign-in screen tells you why',
      'The app tour is no longer offered while you are offline',
      'It is offered when the connection is back, if you have not seen it',
      'the racks on screen are up to date and to choose again, instead of \\"Reload the page\\"',
      'your rack choices are kept and checked when you complete picking',
      'explains why its rack cannot be chosen',
      'Could not reach the server. Check your connection and try again.',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no recorded-quantity word, no exclamation marks, nothing about misuse', () => {
    const text = JSON.stringify(release()).toLowerCase();
    expect(text).not.toMatch(/\bbook\b(?!s tab)/);
    for (const word of ['!', 'secur', 'attack', 'bypass', 'vulnerab', 'exploit', 'leak', 'abuse', 'misuse']) {
      expect(text, word).not.toContain(word);
    }
  });
});
