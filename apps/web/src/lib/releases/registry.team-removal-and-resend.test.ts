import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-team-removal-resend (2026-12-07): the removing a member and Resend release (PRs #531 and
 * #478, web only) is published at the top, directly below the Liquid Glass draft and above the clearer confirmations
 * and messages release.
 */
const ID = 'team-removal-and-resend-2026-12';
const AT = '2026-12-07T04:12:00Z';
// Re-pinned by docs/whats-new-wording-1207 (2026-12-07; was: AT): the Liquid Glass placeholder takes the minute of the settings ask first and plainer words release above this one.
// Re-pinned by release-notes/settings-messages-and-page-rules (2026-12-08; was: '2026-12-07T15:46:00Z'): the settings messages and page rules release is published at the top, so the Liquid Glass placeholder takes its minute.
const PLACEHOLDER_AT = '2026-12-08T03:50:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;

describe('the removing a member and Resend release', () => {
  it('is published once, at revision 1, below the Liquid Glass draft and the newer releases', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[5]?.id).toBe(ID);
    expect(RELEASES[6]?.id).toBe('clearer-confirmations-and-messages-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated a whole minute in the past, after the release below it, and the placeholder takes the minute of the newer release above it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(PLACEHOLDER_AT);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[6]!.publishedAt));
  });

  it('has the two Team entries, told to the people who can invite or remove members', () => {
    expect(release().audience).toBeUndefined();
    expect(release().entries.map((e) => [e.id, e.category, e.area, e.link ?? null])).toEqual([
      [
        'removing-a-member-releases-open-work',
        'improved',
        'Team',
        { href: '/dashboard/team', label: 'Team' },
      ],
      [
        'resend-says-when-an-invite-cannot-be-resent',
        'improved',
        'Team',
        { href: '/dashboard/team', label: 'Team' },
      ],
    ]);
    for (const e of release().entries) {
      expect(e.audience).toEqual({ anyPermission: ['members:invite', 'members:remove'] });
    }
  });

  it('keeps the owner-approved sentences', () => {
    expect(release().title).toBe('Removing a member hands their open work back');
    expect(entry('removing-a-member-releases-open-work').whatToDo).toBe(
      'After removing someone, reassign the released work. If they had sent an invitation that is still needed, send a new one.',
    );
    expect(entry('removing-a-member-releases-open-work').whatToDo).not.toContain('removed before');
    expect(entry('resend-says-when-an-invite-cannot-be-resent').whatToDo).toBe(
      'If you see either sentence, use Invite member to send a new invitation.',
    );
  });
});
