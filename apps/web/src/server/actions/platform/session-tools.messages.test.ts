// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the console's session tools tell the admin (S5-R2b review fixes): the
 * sessions part of "Sign out everywhere and require a new password" is told
 * from the count taken BEFORE the password step, and a press that got no
 * answer says so (it never says "nothing was changed"). The service is a
 * stub here; its own tests hold what it does. Made-up people only.
 */

const h = vi.hoisted(() => ({
  one: vi.fn(),
  all: vi.fn(),
  force: vi.fn(),
}));

vi.mock('@/server/services/platform/session-tools', () => ({
  endOneMemberSession: h.one,
  endAllMemberSessions: h.all,
  forceMemberPasswordReset: h.force,
}));

import {
  endAllMemberSessionsAction,
  endMemberSessionAction,
  forceMemberPasswordResetAction,
} from './session-tools';

const INPUT = {
  organizationId: '0e000000-0000-4000-8000-000000000001',
  userId: '0e000000-0000-4000-8000-0000000000b1',
  confirmEmail: 'riley@example.test',
};

const STEPS: {
  passwordReplaced: true;
  sessionsEnded: boolean;
  sessionsCount: number | null;
  sessionsCapped: boolean;
  devicesTold: boolean;
  sessionsRemaining: number | null;
  resetEmailSent: boolean;
} = {
  passwordReplaced: true,
  sessionsEnded: true,
  sessionsCount: 2,
  sessionsCapped: false,
  devicesTold: true,
  sessionsRemaining: null,
  resetEmailSent: true,
};

async function forced(steps: Partial<typeof STEPS>, recorded = true) {
  h.force.mockResolvedValue({
    ok: true,
    steps: { ...STEPS, ...steps },
    email: 'riley@example.test',
    recorded,
  });
  const res = await forceMemberPasswordResetAction(INPUT);
  if (!res.ok) throw new Error('expected ok');
  return res.data;
}

beforeEach(() => vi.clearAllMocks());

describe('Sign out everywhere and require a new password: the sessions sentence', () => {
  it('says how many sessions the account had when the press began, and that they were ended', async () => {
    const done = await forced({});
    expect(done.message).toBe(
      'The password was replaced with one nobody knows, so the old one no longer works. ' +
        'The account had 2 sessions when you pressed, and they were ended; open pages are signed out right away, and other devices the next time they load a page. ' +
        'A password-reset email was sent to riley@example.test.',
    );
    expect(done.complete).toBe(true);
    expect(done.message).not.toMatch(/No session was active|could NOT be ended/);
  });

  it('one session, a capped list, none, and an unknown count', async () => {
    expect((await forced({ sessionsCount: 1 })).message).toContain(
      'The account had 1 session when you pressed, and it was ended;',
    );
    expect((await forced({ sessionsCount: 50, sessionsCapped: true })).message).toContain(
      'The account had 50 or more sessions when you pressed, and they were ended;',
    );
    expect((await forced({ sessionsCount: 0 })).message).toContain('No session was active.');
    expect((await forced({ sessionsCount: null })).message).toContain(
      'Every session was ended; open pages are signed out right away, and other devices the next time they load a page.',
    );
  });

  it('ended by the password change but open devices were not told: said as it is, no "press End all sessions"', async () => {
    const done = await forced({ devicesTold: false });
    expect(done.message).toContain(
      'The account had 2 sessions when you pressed, and they were ended; open pages were not told, so every device is signed out the next time it loads a page.',
    );
    expect(done.message).not.toContain('press End all sessions');
    expect(done.complete).toBe(true);
  });

  it('sessions remain after the end step failed: how many, and to press End all sessions', async () => {
    const done = await forced({ sessionsEnded: false, devicesTold: false, sessionsRemaining: 2 });
    expect(done.message).toContain('2 sessions remain: press End all sessions.');
    expect(done.message).not.toContain('could NOT be ended');
    expect(done.complete).toBe(false);
    expect((await forced({ sessionsEnded: false, sessionsRemaining: 1 })).message).toContain(
      '1 session remains: press End all sessions.',
    );
  });

  it('sessions that cannot be checked: said, never "could NOT be ended"', async () => {
    const done = await forced({ sessionsEnded: false, sessionsRemaining: null });
    expect(done.message).toContain(
      'It could not be checked whether the sessions were ended: reload the sessions list, and press End all sessions if any remain.',
    );
    expect(done.message).not.toContain('could NOT be ended');
  });
});

describe('a press that got NO ANSWER says so, and never "nothing was changed"', () => {
  it('the password step: the old password may no longer work', async () => {
    h.force.mockResolvedValue({ ok: false, code: 'password_unknown', recorded: true });
    const res = await forceMemberPasswordResetAction(INPUT);
    if (res.ok) throw new Error('expected a refusal');
    expect(res.error.message).toBe(
      "No answer came back, so it is not known whether the password was replaced or the sessions ended. The member's old password may no longer work; press Send password reset on the Users tab if they did not get an email. Reload the sessions list, and press Sign out everywhere and require a new password again if sessions remain.",
    );
    expect(res.error.message).not.toMatch(/nothing was changed/i);
    expect(res.error.details).toMatchObject({ code: 'password_unknown' });
  });

  it('End all sessions: reload the list, press again if sessions remain', async () => {
    h.all.mockResolvedValue({ ok: false, code: 'end_unknown', recorded: true });
    const res = await endAllMemberSessionsAction(INPUT);
    if (res.ok) throw new Error('expected a refusal');
    expect(res.error.message).toBe(
      'No answer came back, so it is not known whether the sessions were ended. They may or may not have been. Reload the sessions list; if sessions remain, press End all sessions again.',
    );
    expect(res.error.message).not.toMatch(/nothing was changed/i);
  });

  it('End this session: the same words', async () => {
    h.one.mockResolvedValue({ ok: false, code: 'end_unknown', recorded: true });
    const res = await endMemberSessionAction({
      organizationId: INPUT.organizationId,
      userId: INPUT.userId,
      session: { ref: '5e55a001', signedInAt: null },
    });
    if (res.ok) throw new Error('expected a refusal');
    expect(res.error.message).toMatch(/^No answer came back/);
  });

  it('an attempt that could not be recorded is said', async () => {
    h.all.mockResolvedValue({ ok: false, code: 'end_unknown', recorded: false });
    const res = await endAllMemberSessionsAction(INPUT);
    if (res.ok) throw new Error('expected a refusal');
    expect(res.error.message).toMatch(/could not be written to the platform audit trail\.$/);
  });

  it('a REFUSAL still says nothing was changed', async () => {
    h.force.mockResolvedValue({ ok: false, code: 'password_not_replaced' });
    h.all.mockResolvedValue({ ok: false, code: 'end_failed' });
    const a = await forceMemberPasswordResetAction(INPUT);
    const b = await endAllMemberSessionsAction(INPUT);
    if (a.ok || b.ok) throw new Error('expected refusals');
    expect(a.error.message).toContain('nothing was changed');
    expect(b.error.message).toContain('nothing was changed');
  });
});
