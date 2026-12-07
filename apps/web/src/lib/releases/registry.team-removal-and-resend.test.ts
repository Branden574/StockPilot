import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-team-removal-resend (2026-12-07): the removing a member and Resend release (PRs #531 and
 * #478, web only) is published at the top, directly below the Liquid Glass draft and above the clearer confirmations
 * and messages release.
 */
const ID = 'team-removal-and-resend-2026-12';
const AT = '2026-12-07T04:12:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;

describe('the removing a member and Resend release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(ID);
    expect(RELEASES[2]?.id).toBe('clearer-confirmations-and-messages-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated a whole minute in the past, after the release below it, and the placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe(AT);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[2]!.publishedAt));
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
