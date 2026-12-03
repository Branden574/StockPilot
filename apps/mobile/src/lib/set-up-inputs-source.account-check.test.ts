import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetSessionEndedForTests,
  AUTH_SIGN_IN_ROUTE,
  signedOutRoute,
} from './account-eviction';
import {
  noteAuthenticatedAnswer,
  resetForcedRefreshBudgetsForTests,
  unauthorizedRefreshBudget,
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
 * or a 429 never proves the account live; it runs on a budget of its own
 * (forced-refresh-budget.ts accountCheckRefreshBudget), never the 401's; and
 * the stored session is read after it in every case, so a session refused
 * for good or removed by auth-js signs the phone out locally to sign-in.
 */

const device = vi.hoisted(() => ({
  refresh: null as null | (() => Promise<unknown>),
  refreshes: 0,
  stored: true,
  signOuts: [] as string[],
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
      signOut: async (opts: { scope?: string }) => {
        device.signOuts.push(opts.scope ?? 'global');
      },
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
/** The time handed to requestAccountCheck: always past its own interval. */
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

describe('the account check is a forced refresh on a budget of its own', () => {
  beforeEach(() => {
    resetForcedRefreshBudgetsForTests();
    __resetSessionEndedForTests();
    clock += 24 * 60 * 60_000;
    setMonotonicClockForTests(() => clock);
    device.refresh = null;
    device.refreshes = 0;
    device.stored = true;
    device.signOuts = [];
  });
  afterAll(() => setMonotonicClockForTests(null));

  it('a renewed session proves the account live after the answer', async () => {
    emptyAnswer();
    device.refresh = async () => LIVE;
    await askForCheck();
    expect(device.refreshes).toBe(1);
    expect(accountLiveSinceAnswer('u1')).toBe(true);
    expect(device.signOuts).toEqual([]);
  });

  it('a 500 or a 429 never proves it live, and counts against its budget', async () => {
    for (const error of [
      { name: 'AuthApiError', status: 500, code: 'unexpected_failure' },
      { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit' },
    ]) {
      resetForcedRefreshBudgetsForTests();
      device.refreshes = 0;
      emptyAnswer();
      device.refresh = refusedWith(error);
      await askForCheck();
      expect(device.refreshes).toBe(1);
      expect(accountLiveSinceAnswer('u1')).toBe(false);
      // Still stored: nothing signed out.
      expect(device.signOuts).toEqual([]);
      // The next ask, at once: refused by its budget (30 s after a refresh that did not sign out).
      device.refresh = async () => LIVE;
      await askForCheck();
      expect(device.refreshes).toBe(1);
      clock += 30_000;
      await askForCheck();
      expect(device.refreshes).toBe(2);
      expect(accountLiveSinceAnswer('u1')).toBe(true);
    }
  });

  it("never waits on the 401's budget: a 401 refresh under way or backing off holds nothing back", async () => {
    emptyAnswer();
    device.refresh = async () => LIVE;
    // The 401's answer has refreshed three times and waits 30 minutes; one more is under way.
    for (let i = 0; i < 3; i += 1) {
      clock += unauthorizedRefreshBudget.waitMs(clock);
      expect(unauthorizedRefreshBudget.take(clock)).toBe(true);
      unauthorizedRefreshBudget.ended(false, clock);
    }
    clock += 30 * 60_000;
    expect(unauthorizedRefreshBudget.take(clock)).toBe(true);
    await askForCheck();
    expect(device.refreshes).toBe(1);
    expect(accountLiveSinceAnswer('u1')).toBe(true);
    unauthorizedRefreshBudget.ended(false, clock);
  });

  it('a renewed session takes its budget back to the first step; a success under the session is the 401 budget\u2019s', async () => {
    device.refresh = refusedWith({ name: 'AuthApiError', status: 503 });
    emptyAnswer();
    await askForCheck();
    clock += 30_000;
    await askForCheck();
    expect(device.refreshes).toBe(2);
    // Two that said nothing: 5 minutes now, whatever the 401's budget does.
    noteAuthenticatedAnswer();
    clock += 30_000;
    await askForCheck();
    expect(device.refreshes).toBe(2);
    clock += 5 * 60_000;
    device.refresh = async () => LIVE;
    await askForCheck();
    expect(device.refreshes).toBe(3);
    // Renewed: the next check may run 30 s after it.
    emptyAnswer();
    clock += 30_000;
    await askForCheck();
    expect(device.refreshes).toBe(4);
  });

  it('a session the server refused for good signs the phone out locally, to sign-in, and starts the budget again', async () => {
    for (const error of [
      { name: 'AuthApiError', status: 400, code: 'user_banned' },
      // Any other refusal with a 4xx status but 429.
      { name: 'AuthApiError', status: 403 },
    ]) {
      clock += 60 * 60_000;
      __resetSessionEndedForTests();
      device.signOuts = [];
      emptyAnswer();
      device.refresh = refusedWith(error);
      device.refreshes = 0;
      await askForCheck();
      expect(device.refreshes).toBe(1);
      expect(accountLiveSinceAnswer('u1')).toBe(false);
      expect(device.signOuts).toEqual(['local']);
      expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
      // Signed out: the next session's first check is not held back.
      device.refresh = async () => LIVE;
      await askForCheck();
      expect(device.refreshes).toBe(2);
    }
  });

  it('a 500 after which auth-js removed the session: signed out locally to sign-in, never left as it is', async () => {
    emptyAnswer();
    device.refresh = async () => {
      // auth-js removes the session on a refusal it does not retry.
      device.stored = false;
      return refusedWith({ name: 'AuthApiError', status: 500, code: 'unexpected_failure' })();
    };
    await askForCheck();
    expect(device.refreshes).toBe(1);
    expect(device.signOuts).toEqual(['local']);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(accountLiveSinceAnswer('u1')).toBe(false);
  });
});
