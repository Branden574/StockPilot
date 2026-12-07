import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setMonotonicClockForTests } from './monotonic-clock';
import {
  accountInNoWorkspace,
  beginSetUpRead,
  forgetSetUpInputs,
  noteAccountLive,
  noteMembershipReadFailed,
  recordMembershipInputs,
  registerSetUpInputsSource,
  resetSetUpInputsForTests,
  setUpInputsStorageKey,
  setUpInputsView,
  subscribeSetUpInputs,
} from './set-up-inputs';

/**
 * WHEN THE PHONE SAYS "You're not in a workspace right now" (the phone
 * follow-up, 2026-12; walk N Unexpected 4). Home, Inventory and the Books tab
 * say it only for this run's membership answer that lists no workspace AND
 * stands: an account check that started after it found the account live (a
 * disabled account's read lists none too). Anything less is "could not
 * check", and keeps "Could not load your workspace..." (NO_WORKSPACE_LINE).
 *
 * Made-up ids only (the repository is public).
 */

const membership = (organizationId: string) => ({
  organizationId,
  role: 'staff',
  organization: { name: organizationId, mfa_policy: 'optional' },
});
const answer = (orgIds: string[], userId = 'u1') =>
  recordMembershipInputs(userId, orgIds.map(membership), beginSetUpRead(), {
    signInId: 'sign-in-1',
    startedAt: 0,
  });

beforeEach(() => {
  resetSetUpInputsForTests();
  setMonotonicClockForTests(() => 1_000_000);
});
afterEach(() => {
  resetSetUpInputsForTests();
  setMonotonicClockForTests(null);
});

describe('accountInNoWorkspace', () => {
  it('nothing read, or nobody signed in: no', () => {
    expect(accountInNoWorkspace(null)).toBe(false);
    expect(accountInNoWorkspace('u1')).toBe(false);
  });

  it('an empty answer alone is could-not-check (a disabled account reads none too)', () => {
    answer([]);
    expect(accountInNoWorkspace('u1')).toBe(false);
  });

  it('an account check that started BEFORE the empty answer speaks for nothing', () => {
    const checkSeq = beginSetUpRead();
    answer([]);
    noteAccountLive('u1', checkSeq);
    expect(accountInNoWorkspace('u1')).toBe(false);
  });

  it('an empty answer, then the account found live by a check started after it: yes', () => {
    answer([]);
    noteAccountLive('u1', beginSetUpRead());
    expect(accountInNoWorkspace('u1')).toBe(true);
    // Another account is not answered for.
    expect(accountInNoWorkspace('u2')).toBe(false);
  });

  it('added back: the next answer lists the workspace, and the line goes', () => {
    answer([]);
    noteAccountLive('u1', beginSetUpRead());
    expect(accountInNoWorkspace('u1')).toBe(true);
    answer(['org-x']);
    expect(accountInNoWorkspace('u1')).toBe(false);
  });

  it('an answer that lists a workspace: no', () => {
    answer(['org-x']);
    noteAccountLive('u1', beginSetUpRead());
    expect(accountInNoWorkspace('u1')).toBe(false);
  });

  it('a later read that failed or did not answer changes nothing kept', () => {
    answer([]);
    noteAccountLive('u1', beginSetUpRead());
    noteMembershipReadFailed('u1', beginSetUpRead(), true);
    noteMembershipReadFailed('u1', beginSetUpRead(), false);
    expect(accountInNoWorkspace('u1')).toBe(true);
  });

  it("an earlier run's saved empty list is no answer about now", async () => {
    const saved = new Map([[setUpInputsStorageKey('u1'), JSON.stringify({ v: 1, orgs: {} })]]);
    await registerSetUpInputsSource({
      storage: {
        getAllKeys: async () => [...saved.keys()],
        getItem: async (k) => saved.get(k) ?? null,
        setItem: async () => {},
      },
      read: async () => {},
    });
    // It was loaded (an earlier run's save), and still says nothing about now.
    expect(setUpInputsView('u1', 'org-x').membershipsFrom).toBe('saved');
    noteAccountLive('u1', beginSetUpRead());
    expect(accountInNoWorkspace('u1')).toBe(false);
  });

  it('a sign-out forgets it', async () => {
    answer([]);
    noteAccountLive('u1', beginSetUpRead());
    await forgetSetUpInputs();
    expect(accountInNoWorkspace('u1')).toBe(false);
  });

  it('the screens hear of each change (the answer, the check), so the line follows at once', () => {
    const heard = vi.fn();
    const stop = subscribeSetUpInputs(heard);
    answer([]);
    const afterAnswer = heard.mock.calls.length;
    expect(afterAnswer).toBeGreaterThan(0);
    noteAccountLive('u1', beginSetUpRead());
    expect(heard.mock.calls.length).toBeGreaterThan(afterAnswer);
    stop();
  });
});
