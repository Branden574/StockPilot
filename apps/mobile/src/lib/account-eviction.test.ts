import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetSessionEndedForTests,
  __resetUnauthorizedBusForTests,
  accountScopedStorageKeys,
  answerUnauthorized,
  AUTH_SIGN_IN_ROUTE,
  AUTH_WELCOME_ROUTE,
  classifyForcedRefresh,
  EVICTION_STEP_ORDER,
  evictedAccountId,
  gateForRevocation,
  clearSessionEnded,
  isInvoluntarySessionEnd,
  markSessionEnded,
  nextGateForProbe,
  notifyUnauthorized,
  probeAndSettle,
  PROBE_MIN_INTERVAL_MS,
  runAccountEviction,
  setUnauthorizedHandler,
  settleProbeResult,
  shouldRunEviction,
  shouldRunProbeNow,
  signedOutRoute,
  UNVERIFIED_RETRY_DELAYS_MS,
  unverifiedRetryDelayMs,
  withTimeout,
} from './account-eviction';
import {
  accountCheckRefreshBudget,
  noteAuthenticatedAnswer,
  resetForcedRefreshBudgetsForTests,
  unauthorizedRefreshBudget,
} from './forced-refresh-budget';
import { setMonotonicClockForTests } from './monotonic-clock';

function steps(overrides: Partial<Record<string, () => Promise<void> | void>> = {}) {
  const calls: string[] = [];
  const make = (name: string) => async () => {
    calls.push(name);
    const o = overrides[name];
    if (o) await o();
  };
  return {
    calls,
    deps: {
      cancelRequests: make('cancelRequests'),
      signOutLocal: make('signOutLocal'),
      clearCaches: make('clearCaches'),
      clearAccountStorage: make('clearAccountStorage'),
      resetNavigation: make('resetNavigation'),
    },
  };
}

describe('runAccountEviction', () => {
  it('runs every step, in the one order that is safe', async () => {
    // Requests are cancelled BEFORE credentials are cleared: an in-flight
    // request that resolves after the token is gone would re-populate a cache
    // we are about to wipe. Navigation is reset LAST so nothing renders
    // against half-cleared state.
    const { calls, deps } = steps();

    const failures = await runAccountEviction(deps);

    expect(calls).toEqual([...EVICTION_STEP_ORDER]);
    expect(failures).toEqual([]);
  });

  it('completes the eviction even when a step throws', async () => {
    // Fail-safe, not fail-fast: the account is already disabled. A Keychain
    // rejection while clearing credentials must not leave the caches, the
    // outbox and the navigation stack behind.
    const { calls, deps } = steps({
      signOutLocal: () => {
        throw new Error('Keychain unavailable');
      },
    });

    const failures = await runAccountEviction(deps);

    expect(calls).toEqual([...EVICTION_STEP_ORDER]);
    expect(failures).toEqual(['signOutLocal']);
  });

  it('reports every failing step and never rejects', async () => {
    const { deps } = steps({
      clearCaches: () => Promise.reject(new Error('db closed')),
      resetNavigation: () => {
        throw new Error('navigator not mounted');
      },
    });

    await expect(runAccountEviction(deps)).resolves.toEqual(['clearCaches', 'resetNavigation']);
  });

  it('cancels requests before it clears credentials', () => {
    expect(EVICTION_STEP_ORDER.indexOf('cancelRequests')).toBeLessThan(
      EVICTION_STEP_ORDER.indexOf('signOutLocal'),
    );
    expect(EVICTION_STEP_ORDER.indexOf('signOutLocal')).toBeLessThan(
      EVICTION_STEP_ORDER.indexOf('clearCaches'),
    );
    expect(EVICTION_STEP_ORDER[EVICTION_STEP_ORDER.length - 1]).toBe('resetNavigation');
  });
});

describe('nextGateForProbe', () => {
  it('maps a confirmed ban to the disabled gate', () => {
    expect(nextGateForProbe('ok', 'disabled')).toBe('disabled');
    expect(nextGateForProbe('unverified', 'disabled')).toBe('disabled');
  });

  it('maps a resolving user back to ok, clearing a stale screen', () => {
    expect(nextGateForProbe('unverified', 'active')).toBe('ok');
    expect(nextGateForProbe('disabled', 'active')).toBe('ok');
  });

  it('maps an identity-server outage to unverified, NEVER to disabled', () => {
    expect(nextGateForProbe('ok', 'unavailable')).toBe('unverified');
  });

  it('changes nothing on unknown — an offline device keeps working', () => {
    expect(nextGateForProbe('ok', 'unknown')).toBeNull();
  });

  it('keeps a disabled account disabled when it goes offline', () => {
    expect(nextGateForProbe('disabled', 'unknown')).toBeNull();
  });

  it('releases the BLOCKING retry screen on an inconclusive retry', () => {
    // Otherwise a warehouse that loses its uplink while the transient screen is
    // up is stuck behind a retry button that can never succeed.
    expect(nextGateForProbe('unverified', 'unknown')).toBe('ok');
  });

  /**
   * 'signed-out' says nothing about the ACCOUNT — only that this device's
   * session is gone. It must therefore move the gate exactly as little as
   * 'unknown' does. Mapping it to 'disabled' would be the fake distinction:
   * an ordinary sign-out-everywhere from another device produces the identical
   * answer, and it would tell a perfectly healthy user to contact their
   * administrator.
   */
  it('never turns a dead session into a disabled account', () => {
    expect(nextGateForProbe('ok', 'signed-out')).toBeNull();
    expect(nextGateForProbe('disabled', 'signed-out')).toBeNull();
    expect(nextGateForProbe('unverified', 'signed-out')).toBe('ok');
  });
});

/**
 * WHERE a signed-out device lands.
 *
 * Before this, a revoked session drained away through supabase-js's own
 * handling and the app fell through the plain `!session` redirect to the
 * MARKETING screen — the observed line-5 symptom. A device that has just been
 * told its session is gone should be asked to sign in, because signing in is
 * the one action that can still learn the truth: GoTrue answers `user_banned`
 * to a disabled user's password grant even though it will not answer a probe.
 */
describe('the signed-out destination latch', () => {
  beforeEach(() => {
    __resetSessionEndedForTests();
  });

  it('defaults to the marketing screen — the pre-existing behaviour', () => {
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
    expect(AUTH_WELCOME_ROUTE).toBe('/(auth)/welcome');
  });

  it('sends a device whose session died to SIGN-IN instead', () => {
    markSessionEnded();
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(AUTH_SIGN_IN_ROUTE).toBe('/(auth)/sign-in');
  });

  /**
   * RootGate's redirect effect depends on `segments`, which has not updated by
   * the time the effect re-runs after the first `replace`. So it fires more
   * than once per sign-out. A read-and-clear latch answered sign-in on the
   * first call and the MARKETING SCREEN on the second, which then won — the
   * bug this replaced, caught on the simulator.
   */
  it('is STABLE across repeated reads — the redirect effect runs more than once', () => {
    markSessionEnded();
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
  });

  it('goes back to the marketing screen once the device is healthy again', () => {
    markSessionEnded();
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    clearSessionEnded();
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });
});

describe('settleProbeResult', () => {
  beforeEach(() => {
    __resetSessionEndedForTests();
  });

  it('signs the device out locally, once, when the session is gone', async () => {
    const signOutLocal = vi.fn(async () => {});

    const gate = await settleProbeResult('ok', 'signed-out', signOutLocal);

    expect(signOutLocal).toHaveBeenCalledTimes(1);
    expect(gate).toBeNull();
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
  });

  it('leaves the session alone for every other verdict', async () => {
    const signOutLocal = vi.fn(async () => {});

    expect(await settleProbeResult('ok', 'disabled', signOutLocal)).toBe('disabled');
    expect(await settleProbeResult('ok', 'active', signOutLocal)).toBe('ok');
    expect(await settleProbeResult('ok', 'unavailable', signOutLocal)).toBe('unverified');
    expect(await settleProbeResult('ok', 'unknown', signOutLocal)).toBeNull();

    expect(signOutLocal).not.toHaveBeenCalled();
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });

  it('still marks the destination when the sign-out itself throws', async () => {
    // The Keychain can reject. The session is gone either way, so the user must
    // still be routed somewhere they can actually recover from.
    const signOutLocal = vi.fn(async () => {
      throw new Error('Keychain unavailable');
    });

    await expect(settleProbeResult('ok', 'signed-out', signOutLocal)).resolves.toBeNull();
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
  });
});

/**
 * WHY THE DESTINATION IS STAKED BEFORE THE PROBE, NOT AFTER IT.
 *
 * Pinned from a simulator run that failed. gotrue-js `await`s `_removeSession()`
 * — which notifies SIGNED_OUT — from INSIDE `getUser()`, before it returns the
 * result. So the app's session hits null, and RootGate's `!session` redirect
 * runs, while the probe call is still on the stack. Marking the destination in
 * the `.then()` is unconditionally too late: the redirect has already read the
 * unstaked latch and sent the device to the marketing screen. Observed exactly
 * that way — a relaunch against a disabled account landed on the marketing
 * screen despite the classifier being correct.
 *
 * So the stake goes up FIRST and comes down if the account turns out to be
 * fine. It cannot produce a false positive: the only thing that consumes it is
 * a redirect that fires because the session is gone, and during a probe the
 * session can only go away if it was already dead.
 */
describe('probeAndSettle', () => {
  beforeEach(() => {
    __resetSessionEndedForTests();
  });

  it('has already staked SIGN-IN by the time the probe drops the session', async () => {
    let routeSeenMidProbe: string | null = null;
    const res = await probeAndSettle(
      'ok',
      async () => {
        // Stands in for gotrue-js's internal _removeSession(): the redirect
        // effect runs HERE, before the probe result exists.
        routeSeenMidProbe = signedOutRoute();
        return { data: { user: null }, error: { name: 'AuthSessionMissingError', status: 400 } };
      },
      async () => {},
    );

    expect(routeSeenMidProbe).toBe(AUTH_SIGN_IN_ROUTE);
    expect(res.result).toBe('signed-out');
    expect(res.gate).toBeNull();
  });

  it('takes the stake back down when the account is healthy', async () => {
    const res = await probeAndSettle(
      'ok',
      async () => ({ data: { user: { id: 'u1' } }, error: null }),
      async () => {},
    );

    expect(res.result).toBe('active');
    expect(res.gate).toBe('ok');
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });

  it('takes it down on an inconclusive answer too — an offline device keeps its session', async () => {
    const res = await probeAndSettle('ok', async () => null, async () => {});

    expect(res.result).toBe('unknown');
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });

  it('leaves it down for a confirmed ban — the disabled screen owns the render', async () => {
    const res = await probeAndSettle(
      'ok',
      async () => ({ data: { user: null }, error: { code: 'user_banned' } }),
      async () => {},
    );

    expect(res.gate).toBe('disabled');
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });

  it('signs out locally when the session is gone', async () => {
    const signOutLocal = vi.fn(async () => {});

    await probeAndSettle(
      'ok',
      async () => ({ data: { user: null }, error: { code: 'refresh_token_not_found' } }),
      signOutLocal,
    );

    expect(signOutLocal).toHaveBeenCalledTimes(1);
  });

  it('classifies a probe that threw as inconclusive rather than exploding', async () => {
    const res = await probeAndSettle(
      'ok',
      async () => {
        throw new Error('Network request failed');
      },
      async () => {},
    );

    expect(res.result).toBe('unknown');
    expect(res.gate).toBeNull();
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });
});

/**
 * The ONLINE half of the fix, and the only place the broadcast's reason is
 * allowed to matter.
 *
 * `user:{id}:sessions` is a PUBLIC realtime channel (broadcast.ts posts with
 * `private: false`), so anyone holding the shipped anon key and a user's uuid
 * can forge a payload on it. Since S5 the listener asks the Auth server first
 * and a message about a live session changes nothing at all
 * (use-session-revocation.forged.test.ts). Letting a forged `reason` alone
 * raise the disabled gate would hand them the ability to terminally reject a
 * warehouse's queued offline work — real data loss on an unauthenticated
 * message.
 *
 * So the two halves are split by what each can be trusted for: the BROADCAST
 * says what happened, and the PROBE corroborates that it happened. A forged
 * disable against a live session is refused because getUser() still resolves
 * the user.
 */
describe('gateForRevocation', () => {
  it('accepts a disable that the probe corroborates', () => {
    expect(gateForRevocation(true, 'signed-out')).toBe('disabled');
  });

  it('accepts a ban the probe confirmed outright, reason or not', () => {
    expect(gateForRevocation(true, 'disabled')).toBe('disabled');
    expect(gateForRevocation(false, 'disabled')).toBe('disabled');
  });

  it('REFUSES a claimed disable while the session is demonstrably alive', () => {
    expect(gateForRevocation(true, 'active')).toBeNull();
  });

  it('refuses a claimed disable it could not corroborate at all', () => {
    expect(gateForRevocation(true, 'unknown')).toBeNull();
    expect(gateForRevocation(true, 'unavailable')).toBeNull();
  });

  it('treats a reasonless revoke exactly as before — an ordinary sign-out', () => {
    expect(gateForRevocation(false, 'signed-out')).toBeNull();
    expect(gateForRevocation(false, 'active')).toBeNull();
    expect(gateForRevocation(false, 'unknown')).toBeNull();
  });
});

describe('accountScopedStorageKeys', () => {
  const keys = [
    'workspace.activeOrgId',
    'workspace.activeWarehouseId.org-1',
    'workspace.activeWarehouseId.org-2',
    'onboarding.whatsNew.seen',
    'scanner.tip.seen',
  ];

  it('picks the keys that belong to the signed-in account', () => {
    expect(accountScopedStorageKeys(keys).sort()).toEqual([
      'workspace.activeOrgId',
      'workspace.activeWarehouseId.org-1',
      'workspace.activeWarehouseId.org-2',
    ]);
  });

  it('leaves device-level preferences alone', () => {
    // These survive a sign-out today and must survive an eviction too: they
    // say nothing about the account, and wiping them would silently reset a
    // shared warehouse device.
    expect(accountScopedStorageKeys(keys)).not.toContain('scanner.tip.seen');
    expect(accountScopedStorageKeys(keys)).not.toContain('onboarding.whatsNew.seen');
  });

  it('is empty when there is nothing to clear', () => {
    expect(accountScopedStorageKeys([])).toEqual([]);
  });
});

describe('shouldRunProbeNow', () => {
  it('always runs the first probe', () => {
    expect(shouldRunProbeNow(1_000, null)).toBe(true);
  });

  it('refuses a second probe inside the window', () => {
    // Every screen on a dead session 401s at once. One getUser() round trip
    // per burst, not one per request.
    expect(shouldRunProbeNow(1_000 + PROBE_MIN_INTERVAL_MS - 1, 1_000)).toBe(false);
  });

  it('allows another probe once the window has passed', () => {
    expect(shouldRunProbeNow(1_000 + PROBE_MIN_INTERVAL_MS, 1_000)).toBe(true);
  });

  it('survives a clock that jumped backwards', () => {
    expect(shouldRunProbeNow(500, 1_000)).toBe(true);
  });
});

describe('withTimeout', () => {
  it('passes the real answer through when it arrives in time', async () => {
    await expect(withTimeout(Promise.resolve('answer'), 50, 'fallback')).resolves.toBe('answer');
  });

  it('falls back rather than waiting forever', async () => {
    // A captive portal accepts the connection and never replies. RN fetch has
    // no default timeout, so without this the force-logout path would hang.
    const never = new Promise<string>(() => {});
    await expect(withTimeout(never, 5, 'fallback')).resolves.toBe('fallback');
  });

  it('treats a rejection as the fallback, never as a throw', async () => {
    await expect(withTimeout(Promise.reject(new Error('offline')), 50, null)).resolves.toBeNull();
  });
});

describe('the unauthorized bus', () => {
  beforeEach(() => __resetUnauthorizedBusForTests());

  it('forwards a 401 to the registered handler exactly once per window', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);

    notifyUnauthorized({ status: 401 }, 1_000);
    notifyUnauthorized({ status: 401 }, 1_500);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('forwards again after the window', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);

    notifyUnauthorized({ status: 401 }, 1_000);
    notifyUnauthorized({ status: 401 }, 1_000 + PROBE_MIN_INTERVAL_MS);

    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('ignores everything that is not a 401', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);

    notifyUnauthorized({ status: 403 }, 1_000);
    notifyUnauthorized({ status: 500 }, 2_000);
    notifyUnauthorized(new Error('Network request failed'), 3_000);
    notifyUnauthorized(null, 4_000);

    expect(handler).not.toHaveBeenCalled();
  });

  it('is safe with no handler mounted, and does not burn the window', () => {
    expect(() => notifyUnauthorized({ status: 401 }, 1_000)).not.toThrow();

    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    notifyUnauthorized({ status: 401 }, 1_001);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('never lets a handler failure escape into the request path', () => {
    setUnauthorizedHandler(() => {
      throw new Error('probe exploded');
    });

    expect(() => notifyUnauthorized({ status: 401 }, 1_000)).not.toThrow();
  });

  it('stops forwarding once the handler is unmounted', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    setUnauthorizedHandler(null);

    notifyUnauthorized({ status: 401 }, 1_000);

    expect(handler).not.toHaveBeenCalled();
  });
});

/**
 * THE EVICTION PRECONDITION — the unauthenticated data-destruction bug.
 *
 * The eviction terminally rejects THIS DEVICE's offline outbox and wipes its
 * SQLite cache. It used to hang off nothing but the transition into `disabled`,
 * and one of the paths into that transition is a FAILED sign-in: GoTrue
 * evaluates the ban BEFORE the password, so `user_banned` comes back for any
 * password at all. Anyone who could reach the sign-in screen and knew one
 * disabled colleague's email address could therefore destroy whatever queued
 * warehouse work was sitting on the device — which, after "Use password
 * instead" on the biometric lock, routinely belongs to somebody else entirely.
 *
 * So the verdict now has to say WHOSE it is. Only a verdict established about
 * the session this device is holding may evict; a verdict typed at the sign-in
 * screen may raise the screen and nothing more.
 */
describe('shouldRunEviction', () => {
  it('refuses to evict on a verdict typed at the SIGN-IN screen', () => {
    expect(
      shouldRunEviction({ state: 'disabled', evidence: 'sign-in', alreadyEvicting: false }),
    ).toBe(false);
  });

  it('evicts when the verdict is about the session this device holds', () => {
    expect(
      shouldRunEviction({ state: 'disabled', evidence: 'session', alreadyEvicting: false }),
    ).toBe(true);
  });

  it('fails CLOSED on an unattributed verdict', () => {
    expect(
      shouldRunEviction({ state: 'disabled', evidence: null, alreadyEvicting: false }),
    ).toBe(false);
  });

  it('never evicts without a confirmed disable', () => {
    for (const state of ['ok', 'unverified'] as const) {
      expect(shouldRunEviction({ state, evidence: 'session', alreadyEvicting: false })).toBe(
        false,
      );
    }
  });

  it('evicts at most once per transition', () => {
    expect(
      shouldRunEviction({ state: 'disabled', evidence: 'session', alreadyEvicting: true }),
    ).toBe(false);
  });
});

/**
 * WHICH auth events mean "this device LOST a session", as opposed to "this
 * device does not have one".
 *
 * auth-js delivers INITIAL_SESSION to every new subscriber, with a null session
 * on a device that has never signed in (GoTrueClient's `callback('INITIAL_SESSION',
 * null)`). Latching the signed-out destination on `!session` therefore fired on
 * a FRESH INSTALL and sent every first-run user to the sign-in screen —
 * `/(auth)/welcome`, the marketing screen, became unreachable at launch.
 *
 * A genuinely revoked session is different: auth-js drops it inside its own
 * initialize() via `_removeSession()`, which notifies SIGNED_OUT. That event is
 * the only trace a relaunch has, and it is the one that must latch.
 */
describe('evictedAccountId: whose queued work the eviction parks', () => {
  it('the session still stored on the device first (the probe was about it)', () => {
    expect(
      evictedAccountId({ storedSessionUserId: 'u1', lastSeenUserId: 'u2', rememberedUserId: 'u3' }),
    ).toBe('u1');
  });

  it('then the account last seen this run (a signed-out probe already dropped the session)', () => {
    expect(
      evictedAccountId({ storedSessionUserId: null, lastSeenUserId: 'u2', rememberedUserId: 'u3' }),
    ).toBe('u2');
  });

  it('then the remembered identity (a relaunch: the revoked session is gone before anything runs)', () => {
    expect(
      evictedAccountId({ storedSessionUserId: null, lastSeenUserId: null, rememberedUserId: 'u3' }),
    ).toBe('u3');
  });

  it('null when nothing names an account (the caller falls back to the whole device)', () => {
    expect(
      evictedAccountId({ storedSessionUserId: null, lastSeenUserId: null, rememberedUserId: null }),
    ).toBeNull();
  });
});

describe('isInvoluntarySessionEnd', () => {
  it('a fresh install is not a lost session', () => {
    expect(isInvoluntarySessionEnd('INITIAL_SESSION', false)).toBe(false);
  });

  it('a dropped session is', () => {
    expect(isInvoluntarySessionEnd('SIGNED_OUT', false)).toBe(true);
  });

  it('ignores every other null-session event', () => {
    for (const event of ['TOKEN_REFRESHED', 'USER_UPDATED', 'PASSWORD_RECOVERY']) {
      expect(isInvoluntarySessionEnd(event, false)).toBe(false);
    }
  });

  it('never latches while a session is still in hand', () => {
    expect(isInvoluntarySessionEnd('SIGNED_OUT', true)).toBe(false);
    expect(isInvoluntarySessionEnd('INITIAL_SESSION', true)).toBe(false);
  });

  it('leaves a signed-out cold launch on the marketing screen', () => {
    __resetSessionEndedForTests();
    if (isInvoluntarySessionEnd('INITIAL_SESSION', false)) markSessionEnded();
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });

  it('still sends a revoked relaunch to sign-in', () => {
    __resetSessionEndedForTests();
    if (isInvoluntarySessionEnd('SIGNED_OUT', false)) markSessionEnded();
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
  });
});

/**
 * A GoTrue 5xx must not blockade an offline-first app.
 *
 * `unverified` used to replace the whole app with a retry button, so an
 * identity-server blip cut a warehouse phone off from its own SQLite cache and
 * its own outbox — the two things built to work without a server. It is now a
 * background condition: the app runs on its cached session and re-probes on a
 * backoff until the answer lands.
 */
describe('unverifiedRetryDelayMs', () => {
  it('retries soon enough to clear a blip on its own', () => {
    expect(unverifiedRetryDelayMs(0)).toBe(UNVERIFIED_RETRY_DELAYS_MS[0]);
    expect(unverifiedRetryDelayMs(0)).toBeLessThanOrEqual(30_000);
  });

  it('backs off rather than hammering an already-failing identity server', () => {
    expect(unverifiedRetryDelayMs(1)).toBeGreaterThan(unverifiedRetryDelayMs(0));
    expect(unverifiedRetryDelayMs(2)).toBeGreaterThan(unverifiedRetryDelayMs(1));
  });

  it('caps, and stays capped for a long outage', () => {
    const last = UNVERIFIED_RETRY_DELAYS_MS[UNVERIFIED_RETRY_DELAYS_MS.length - 1];
    expect(unverifiedRetryDelayMs(UNVERIFIED_RETRY_DELAYS_MS.length)).toBe(last);
    expect(unverifiedRetryDelayMs(9_999)).toBe(last);
  });

  it('never schedules a zero or negative timer', () => {
    for (const attempt of [-5, -1, 0, 1, 4, 40]) {
      expect(unverifiedRetryDelayMs(attempt)).toBeGreaterThan(0);
    }
  });
});

/**
 * docket #598 A25, and its review. A disabled account's writes are refused
 * 401 ("Sign in again to continue."), but the auth server still answers the
 * user read for a banned user while the access token lives, so the probe said
 * 'active' and the phone stayed signed in until its next token refresh. Now a
 * 401 the user read cannot explain forces ONE session refresh, whatever the
 * 401's body says (the web API's bodies do not tell the reasons apart). A
 * refresh refused for good, or one after which no session is stored, signs
 * the phone out at once (the sign-in screen, the queue kept). The refresh is
 * decided by its own answer, never by the user read, and on a budget of its
 * own; a 401 the budget refuses is retried once when it allows.
 */
describe('a 401 the user read cannot explain forces one session refresh (#598 A25)', () => {
  beforeEach(() => {
    __resetSessionEndedForTests();
    __resetUnauthorizedBusForTests();
    resetForcedRefreshBudgetsForTests();
    setMonotonicClockForTests(null);
  });
  afterEach(() => {
    __resetUnauthorizedBusForTests();
    vi.useRealTimers();
    setMonotonicClockForTests(null);
  });

  const live = { data: { session: { user: { id: 'u1' } }, user: { id: 'u1' } }, error: null };
  const refused = (error: Record<string, unknown>) => ({
    data: { session: null, user: null },
    error,
  });
  const BANNED = refused({
    name: 'AuthApiError',
    status: 400,
    code: 'user_banned',
    message: 'Invalid Refresh Token: User Banned',
  });
  const OFFLINE = refused({
    name: 'AuthRetryableFetchError',
    status: 0,
    message: 'Network request failed',
  });
  // What auth-js hands back for an auth server that failed (it removes the
  // session on each, as it does on every refusal it does not retry).
  const SERVER_ERROR = refused({ name: 'AuthApiError', status: 500, code: 'unexpected_failure' });
  const SERVER_ERROR_NO_CODE = refused({ name: 'AuthApiError', status: 500 });
  const RATE_LIMITED = refused({
    name: 'AuthApiError',
    status: 429,
    code: 'over_request_rate_limit',
  });
  const HTML_PAGE = refused({ name: 'AuthUnknownError', status: 502 });
  const NO_STATUS = refused({ name: 'AuthUnknownError', message: 'Unexpected token <' });
  const NO_CODE_400 = refused({ name: 'AuthApiError', status: 400 });

  it('gone for the explicit invalid-session codes and for any other refusal with a 4xx status but 429', () => {
    expect(classifyForcedRefresh(live)).toBe('live');
    expect(classifyForcedRefresh(BANNED)).toBe('gone');
    for (const code of [
      'refresh_token_not_found',
      'refresh_token_already_used',
      'session_not_found',
      'session_expired',
      'user_not_found',
      'invalid_grant',
    ]) {
      expect(classifyForcedRefresh(refused({ name: 'AuthApiError', status: 400, code }))).toBe(
        'gone',
      );
    }
    expect(classifyForcedRefresh(refused({ name: 'AuthSessionMissingError', status: 400 }))).toBe(
      'gone',
    );
    // A refusal auth-js does not retry, with no code, or one not listed.
    for (const status of [400, 401, 403, 404, 422]) {
      expect(classifyForcedRefresh(refused({ name: 'AuthApiError', status }))).toBe('gone');
      expect(
        classifyForcedRefresh(refused({ name: 'AuthApiError', status, code: 'validation_failed' })),
      ).toBe('gone');
    }
  });

  it('unknown for a failure auth-js retries, a 5xx, a 429 and an answer with no status', () => {
    for (const answer of [
      OFFLINE,
      refused({ name: 'AuthRetryableFetchError', status: 503 }),
      SERVER_ERROR,
      SERVER_ERROR_NO_CODE,
      RATE_LIMITED,
      HTML_PAGE,
      NO_STATUS,
      null,
      { data: { session: null, user: null }, error: null },
    ]) {
      expect(classifyForcedRefresh(answer)).toBe('unknown');
    }
    // Free text is never read: a message that names a ban is not a code.
    expect(
      classifyForcedRefresh(refused({ name: 'AuthApiError', status: 500, message: 'User Banned' })),
    ).toBe('unknown');
  });

  function deps(
    probe: string,
    refreshAnswer: unknown,
    opts: { stored?: boolean; userId?: string } = {},
  ) {
    const calls: string[] = [];
    const device = { stored: opts.stored ?? true, userId: opts.userId ?? 'u1' };
    return {
      calls,
      device,
      deps: {
        probe: async () => {
          calls.push('probe');
          return probe as Parameters<typeof nextGateForProbe>[1];
        },
        current: () => 'ok' as const,
        refresh: async () => {
          calls.push('refresh');
          return refreshAnswer;
        },
        signOutLocal: async () => {
          calls.push('signOutLocal');
        },
        storedSession: async () => ({
          present: device.stored,
          userId: device.stored ? device.userId : null,
        }),
        applyGate: (gate: string) => {
          calls.push(`applyGate:${gate}`);
        },
      },
    };
  }

  it('the user read says active and the refresh is refused: signed out at once, to sign-in', async () => {
    const { calls, deps: d } = deps('active', BANNED);
    const out = await answerUnauthorized(d);
    expect(out).toMatchObject({ probe: 'active', refresh: 'gone' });
    expect(calls).toEqual(['probe', 'refresh', 'signOutLocal']);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
  });

  it('a refusal with a 4xx and no listed code signs out the same way', async () => {
    const { calls, deps: d } = deps('active', NO_CODE_400);
    expect(await answerUnauthorized(d)).toMatchObject({ refresh: 'gone' });
    expect(calls).toEqual(['probe', 'refresh', 'signOutLocal']);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
  });

  it('the refresh renews the session: nothing ends, and the latch is down', async () => {
    const { calls, deps: d } = deps('active', live);
    expect(await answerUnauthorized(d)).toMatchObject({ refresh: 'live', gate: null });
    expect(calls).toEqual(['probe', 'refresh']);
    expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
  });

  it('a plain network failure, or no answer in time, with the session still stored, never signs out', async () => {
    for (const answer of [OFFLINE, null]) {
      resetForcedRefreshBudgetsForTests();
      const { calls, deps: d } = deps('active', answer);
      expect(await answerUnauthorized(d)).toMatchObject({ refresh: 'unknown', gate: null });
      expect(calls).toEqual(['probe', 'refresh']);
      expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
    }
    resetForcedRefreshBudgetsForTests();
    const { calls, deps: d } = deps('active', live);
    d.refresh = async () => {
      calls.push('refresh');
      throw new Error('offline');
    };
    expect(await answerUnauthorized(d)).toMatchObject({ refresh: 'unknown' });
    expect(calls).not.toContain('signOutLocal');
  });

  it('a 500, a 429 or no status is never gone; when auth-js removed the session anyway, the phone signs out locally to sign-in', async () => {
    for (const answer of [SERVER_ERROR, RATE_LIMITED, HTML_PAGE, NO_STATUS]) {
      resetForcedRefreshBudgetsForTests();
      __resetSessionEndedForTests();
      // Still stored: the latch comes down, nothing ends.
      const kept = deps('active', answer, { stored: true });
      expect(await answerUnauthorized(kept.deps)).toMatchObject({ refresh: 'unknown', gate: null });
      expect(kept.calls).toEqual(['probe', 'refresh']);
      expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);

      // auth-js removed it inside the refresh (as it does on a 500 or a
      // 429): the local sign-out, marked as a session that ended, so the
      // phone lands on sign-in with its queue kept.
      resetForcedRefreshBudgetsForTests();
      __resetSessionEndedForTests();
      const removed = deps('active', answer, { stored: false });
      expect(await answerUnauthorized(removed.deps)).toMatchObject({ refresh: 'unknown' });
      expect(removed.calls).toEqual(['probe', 'refresh', 'signOutLocal']);
      expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    }
  });

  it('no refresh when the user read already answered (signed out, disabled, or nothing known)', async () => {
    for (const probe of ['signed-out', 'disabled', 'unknown', 'unavailable']) {
      const { calls, deps: d } = deps(probe, BANNED);
      expect(await answerUnauthorized(d)).toMatchObject({ probe, refresh: null });
      expect(calls).toEqual(['probe']);
    }
  });

  it('through the bus: every 401 forces one, whatever its body says; a burst forces one; a 403 or a network failure none', async () => {
    const { calls, deps: d } = deps('active', live);
    setUnauthorizedHandler(() => {
      void answerUnauthorized(d);
    });
    notifyUnauthorized({ status: 403 }, 500);
    notifyUnauthorized(new Error('Network request failed'), 600);
    expect(calls).toEqual([]);
    // The bodies the web API sends for every reason (lib/auth/api-context.ts
    // withApiContext null): they do not say which, so nothing is narrowed.
    for (const at of [1_000, 1_200, 5_000, 20_000]) {
      notifyUnauthorized({ status: 401, code: 'unauthenticated' }, at);
    }
    await vi.waitFor(() => expect(calls).toEqual(['probe', 'refresh']));
    noteAuthenticatedAnswer();
    let now = 0;
    setMonotonicClockForTests(() => now);
    resetForcedRefreshBudgetsForTests();
    for (const [i, body] of [{ status: 401, code: 'unauthorized' }, { status: 401 }].entries()) {
      notifyUnauthorized(body, 1_000 + (i + 1) * PROBE_MIN_INTERVAL_MS);
      await vi.waitFor(() => expect(calls.filter((c) => c === 'refresh')).toHaveLength(i + 2));
      now += PROBE_MIN_INTERVAL_MS;
      noteAuthenticatedAnswer();
    }
  });

  it('backs off after each refresh that did not sign out, with no success in between: 30 s, then 5 min, then 30 min', async () => {
    let now = 1_000_000;
    setMonotonicClockForTests(() => now);
    const refreshes = async () => {
      const { calls, deps: d } = deps('active', live);
      await answerUnauthorized(d);
      __resetUnauthorizedBusForTests(); // the retry each refusal schedules: tested below
      return calls.filter((c) => c === 'refresh').length;
    };
    expect(await refreshes()).toBe(1);
    now += 29_999;
    expect(await refreshes()).toBe(0);
    now += 1;
    expect(await refreshes()).toBe(1); // 30 s after the first
    now += 5 * 60_000 - 1;
    expect(await refreshes()).toBe(0);
    now += 1;
    expect(await refreshes()).toBe(1); // 5 min after the second
    now += 30 * 60_000 - 1;
    expect(await refreshes()).toBe(0);
    now += 1;
    expect(await refreshes()).toBe(1); // 30 min after the third
    now += 29 * 60_000;
    expect(await refreshes()).toBe(0); // and 30 min after every later one
    // A request answered with success under the session in between: back
    // to the first step, so one runs 30 s after the last, never sooner.
    noteAuthenticatedAnswer();
    now -= 29 * 60_000 - 29_999;
    expect(await refreshes()).toBe(0);
    now += 1;
    expect(await refreshes()).toBe(1);
  });

  it('has a budget of its own: an account check backing off never holds it back', async () => {
    let now = 0;
    setMonotonicClockForTests(() => now);
    // The account check has run three times and waits 30 minutes.
    for (let i = 0; i < 3; i += 1) {
      now += accountCheckRefreshBudget.waitMs(now);
      expect(accountCheckRefreshBudget.take(now)).toBe(true);
      accountCheckRefreshBudget.ended(false, now);
    }
    expect(accountCheckRefreshBudget.waitMs(now)).toBe(30 * 60_000);
    // ...and one is under way right now.
    now += 30 * 60_000;
    expect(accountCheckRefreshBudget.take(now)).toBe(true);
    const first = deps('active', live);
    await answerUnauthorized(first.deps);
    expect(first.calls).toEqual(['probe', 'refresh']);
    // Every 30 s while the check backs off, with a success in between.
    for (let i = 0; i < 3; i += 1) {
      now += 30_000;
      noteAuthenticatedAnswer();
      const next = deps('active', live);
      await answerUnauthorized(next.deps);
      expect(next.calls).toEqual(['probe', 'refresh']);
    }
    accountCheckRefreshBudget.ended(false, now);
  });

  it('a 401 refused by the budget is retried once, when the window opens', async () => {
    vi.useFakeTimers();
    let now = 0;
    setMonotonicClockForTests(() => now);
    const advance = async (ms: number) => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
    };
    await answerUnauthorized(deps('active', live).deps);
    // 10 s later: refused by the budget (30 s), and not dropped.
    await advance(10_000);
    const refusedNow = deps('active', BANNED);
    await answerUnauthorized(refusedNow.deps);
    expect(refusedNow.calls).toEqual(['probe']);
    // A second 401 meanwhile schedules no second retry.
    const another = deps('active', BANNED);
    await answerUnauthorized(another.deps);
    await advance(19_999);
    expect(refusedNow.calls).toEqual(['probe']);
    await advance(1);
    await vi.waitFor(() =>
      expect(refusedNow.calls).toEqual(['probe', 'probe', 'refresh', 'signOutLocal']),
    );
    expect(another.calls).toEqual(['probe']);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
  });

  it('the retry is dropped when the account signed out, another signed in, or a request succeeded under the session meanwhile', async () => {
    vi.useFakeTimers();
    let now = 0;
    setMonotonicClockForTests(() => now);
    const advance = async (ms: number) => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
    };
    const cases: [string, (d: ReturnType<typeof deps>) => void][] = [
      ['signed out', (d) => (d.device.stored = false)],
      ['another account', (d) => (d.device.userId = 'u2')],
      ['a success', () => noteAuthenticatedAnswer()],
    ];
    for (const [, meanwhile] of cases) {
      resetForcedRefreshBudgetsForTests();
      await answerUnauthorized(deps('active', live).deps);
      const waiting = deps('active', BANNED);
      await answerUnauthorized(waiting.deps);
      expect(waiting.calls).toEqual(['probe']);
      meanwhile(waiting);
      await advance(30 * 60_000);
      expect(waiting.calls).toEqual(['probe']);
    }
  });

  it('the wait is on the monotonic clock: setting the phone clock back or ahead does not reopen it', async () => {
    let now = 50_000;
    setMonotonicClockForTests(() => now);
    const wall = vi.spyOn(Date, 'now');
    try {
      const { deps: d } = deps('active', live);
      await answerUnauthorized(d);
      // The wall clock jumps a day ahead, then a day back; the monotonic one moves 1 s.
      wall.mockReturnValue(Date.UTC(2030, 0, 2));
      now += 1_000;
      const ahead = deps('active', live);
      await answerUnauthorized(ahead.deps);
      expect(ahead.calls).toEqual(['probe']);
      wall.mockReturnValue(Date.UTC(2020, 0, 1));
      const back = deps('active', live);
      await answerUnauthorized(back.deps);
      expect(back.calls).toEqual(['probe']);
    } finally {
      wall.mockRestore();
    }
  });

  it('a refresh that signed the phone out starts the steps again; one at a time', async () => {
    let now = 0;
    setMonotonicClockForTests(() => now);
    await answerUnauthorized(deps('active', live).deps);
    now += 30_000;
    const gone = deps('active', BANNED);
    await answerUnauthorized(gone.deps);
    expect(gone.calls).toContain('refresh');
    // Signed out: the next session's first forced refresh is not held back.
    const next = deps('active', live);
    await answerUnauthorized(next.deps);
    expect(next.calls).toContain('refresh');
    // One already under way refuses a second, and schedules no retry: its
    // answer is this one's too.
    now += 60 * 60_000;
    expect(unauthorizedRefreshBudget.take(now)).toBe(true);
    const meanwhile = deps('active', live);
    await answerUnauthorized(meanwhile.deps);
    expect(meanwhile.calls).toEqual(['probe']);
    unauthorizedRefreshBudget.ended(false, now);
  });
});
