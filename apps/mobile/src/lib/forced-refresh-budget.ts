import { monotonicNow } from './monotonic-clock';

/**
 * HOW OFTEN THE PHONE MAY FORCE A SESSION REFRESH (review of docket #598
 * A25). Two callers force one: the answer to a 401 whose body says the
 * session is not valid (account-eviction.ts answerUnauthorized) and the
 * account check the drains ask for (set-up-inputs-source.ts
 * checkAccountNow). They share this one budget.
 *
 * After a forced refresh that did not sign the phone out, the next one is
 * allowed only after FORCED_REFRESH_BACKOFF_MS: 30 seconds after the first,
 * 5 minutes after the second, 30 minutes after the third and every later
 * one. A request the server answered with success under the session
 * (api.ts, noteAuthenticatedAnswer) starts the steps again, and so does a
 * forced refresh that signed the phone out (the next session is a new one).
 * One at a time: a refresh already under way refuses a second.
 *
 * On the monotonic clock (monotonic-clock.ts): a change of the phone's clock
 * neither reopens nor stretches the wait.
 */

export const FORCED_REFRESH_BACKOFF_MS: readonly number[] = [30_000, 5 * 60_000, 30 * 60_000];

/** Forced refreshes since the steps last started again that did not sign out. */
let kept = 0;
/** When the last of those ended (monotonic milliseconds). */
let lastEndedAt: number | null = null;
let inFlight = false;

/** The wait after `count` forced refreshes that did not sign out (0 for none). */
export function forcedRefreshWaitMs(count: number): number {
  if (count <= 0) return 0;
  return FORCED_REFRESH_BACKOFF_MS[Math.min(count, FORCED_REFRESH_BACKOFF_MS.length) - 1];
}

/**
 * Takes the budget for one forced refresh: true when one may run now. The
 * caller then runs it and ALWAYS calls forcedRefreshEnded, whatever happened.
 */
export function takeForcedRefresh(now: number = monotonicNow()): boolean {
  if (inFlight) return false;
  if (lastEndedAt !== null && now - lastEndedAt < forcedRefreshWaitMs(kept)) return false;
  inFlight = true;
  return true;
}

/** The forced refresh taken above has ended; `signedOut`: the session is gone after it. */
export function forcedRefreshEnded(signedOut: boolean, now: number = monotonicNow()): void {
  inFlight = false;
  if (signedOut) {
    kept = 0;
    lastEndedAt = null;
    return;
  }
  kept += 1;
  lastEndedAt = now;
}

/** A request answered with success under the session (api.ts): the steps start again. */
export function noteAuthenticatedAnswer(): void {
  kept = 0;
  lastEndedAt = null;
}

/** Tests only. */
export function resetForcedRefreshBudgetForTests(): void {
  kept = 0;
  lastEndedAt = null;
  inFlight = false;
}
