import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  forcedRefreshEnded,
  noteAuthenticatedAnswer,
  resetForcedRefreshBudgetForTests,
  takeForcedRefresh,
} from './forced-refresh-budget';
import { setMonotonicClockForTests } from './monotonic-clock';
import {
  ACCOUNT_CHECK_MIN_INTERVAL_MS,
  accountLiveSinceAnswer,
  beginSetUpRead,
  recordMembershipInputs,
  requestAccountCheck,
} from './set-up-inputs';
import { connectSetUpInputs } from './set-up-inputs-source';

/**
 * THE ACCOUNT CHECK (set-up-inputs-source.ts checkAccountNow) is a forced
 * session refresh (review of docket #598 A25 and B170): it is classified as
 * the 401's refresh is (account-eviction.ts classifyForcedRefresh), so a 500
 * or a 429 never proves the account live, and it runs only within the budget
 * it shares with the 401's refresh (forced-refresh-budget.ts).
 */

const device = vi.hoisted(() => ({
  refresh: null as null | (() => Promise<unknown>),
  refreshes: 0,
  stored: true,
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: async () => [],
    getItem: async () => null,
    setItem: async () => {},
  },
}));
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      refreshSession: () => {
        device.refreshes += 1;
        return device.refresh ? device.refresh() : Promise.resolve(null);
      },
      getUser: async () => ({ data: { user: null }, error: null }),
    },
  },
  readDeviceAuthSession: async () => ({
    present: device.stored,
    userId: device.stored ? 'u1' : null,
    stepUpOwed: false,
  }),
}));
vi.mock('./use-workspace', () => ({ loadOrgs: async () => null }));
vi.mock('./mfa-reconcile', () => ({ handOverLiveUser: (answer: unknown) => answer }));
vi.mock('./set-up-hold', () => ({ noteSavedHoldWorkspace: () => {} }));
vi.mock('./workspace-keys', () => ({
  readSavedWorkspace: async () => ({ orgId: null, ownerId: null }),
}));

const LIVE = { data: { session: { user: { id: 'u1' } }, user: { id: 'u1' } }, error: null };
const refusedWith = (error: Record<string, unknown>) => async () => ({
  data: { session: null, user: null },
  error,
});

let clock = 0;
/** Wall time handed to requestAccountCheck: always past its own interval. */
let wall = 0;
async function askForCheck(): Promise<void> {
  wall += ACCOUNT_CHECK_MIN_INTERVAL_MS;
  requestAccountCheck(wall);
  // The check runs in the background: let it end.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * u1's membership answer listed no workspace at all, after one that listed
 * org-a: the first of a new run of empty answers.
 */
function emptyAnswer(): void {
  recordMembershipInputs(
    'u1',
    [
      {
        organizationId: 'org-a',
        role: 'staff',
        organization: { name: 'A', mfa_policy: 'optional' },
      },
    ],
    beginSetUpRead(),
  );
  recordMembershipInputs('u1', [], beginSetUpRead());
}

connectSetUpInputs();

describe('the account check is a forced refresh within the shared budget', () => {
  beforeEach(() => {
    resetForcedRefreshBudgetForTests();
    clock += 24 * 60 * 60_000;
    setMonotonicClockForTests(() => clock);
    device.refresh = null;
    device.refreshes = 0;
    device.stored = true;
  });
  afterAll(() => setMonotonicClockForTests(null));

  it('a renewed session proves the account live after the answer', async () => {
    emptyAnswer();
    device.refresh = async () => LIVE;
    await askForCheck();
    expect(device.refreshes).toBe(1);
    expect(accountLiveSinceAnswer('u1')).toBe(true);
  });

  it('a 500 or a 429 never proves it live, and counts against the budget', async () => {
    for (const error of [
      { name: 'AuthApiError', status: 500, code: 'unexpected_failure' },
      { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit' },
    ]) {
      resetForcedRefreshBudgetForTests();
      device.refreshes = 0;
      emptyAnswer();
      device.refresh = refusedWith(error);
      await askForCheck();
      expect(device.refreshes).toBe(1);
      expect(accountLiveSinceAnswer('u1')).toBe(false);
      // The next ask, at once: refused by the budget (30 s after a refresh that did not sign out).
      device.refresh = async () => LIVE;
      await askForCheck();
      expect(device.refreshes).toBe(1);
      clock += 30_000;
      await askForCheck();
      expect(device.refreshes).toBe(2);
      expect(accountLiveSinceAnswer('u1')).toBe(true);
    }
  });

  it("waits while a 401's forced refresh holds the budget, and runs once it allows", async () => {
    emptyAnswer();
    device.refresh = async () => LIVE;
    expect(takeForcedRefresh()).toBe(true); // the 401's refresh, under way
    await askForCheck();
    expect(device.refreshes).toBe(0);
    forcedRefreshEnded(false); // it renewed the session
    await askForCheck();
    expect(device.refreshes).toBe(0); // 30 s first
    noteAuthenticatedAnswer(); // a request answered under the session
    await askForCheck();
    expect(device.refreshes).toBe(1);
    expect(accountLiveSinceAnswer('u1')).toBe(true);
  });

  it('a session the server refused, or one auth-js removed, starts the budget again', async () => {
    emptyAnswer();
    device.refresh = refusedWith({ name: 'AuthApiError', status: 400, code: 'user_banned' });
    device.stored = false;
    await askForCheck();
    expect(device.refreshes).toBe(1);
    expect(accountLiveSinceAnswer('u1')).toBe(false);
    // Signed out: the next session's first check is not held back.
    device.stored = true;
    device.refresh = async () => LIVE;
    await askForCheck();
    expect(device.refreshes).toBe(2);
  });
});
