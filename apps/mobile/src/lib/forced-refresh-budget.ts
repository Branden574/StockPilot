import { monotonicNow } from './monotonic-clock';

/**
 * HOW OFTEN THE PHONE MAY FORCE A SESSION REFRESH (review of docket #598
 * A25). Two callers force one, each on a budget of its own, so neither ever
 * waits on the other:
 *   - the answer to a 401 (account-eviction.ts answerUnauthorized):
 *     unauthorizedRefreshBudget;
 *   - the account check an answer with no workspace asks for
 *     (set-up-inputs-source.ts checkAccountNow): accountCheckRefreshBudget.
 *
 * After a forced refresh that did not sign the phone out, the next one on
 * the same budget is allowed only after FORCED_REFRESH_BACKOFF_MS: 30 seconds
 * after the first, 5 minutes after the second, 30 minutes after the third and
 * every later one. The wait grows only across refreshes with no success in
 * between: a request the server answered with success under the session
 * (api.ts, noteAuthenticatedAnswer) takes the 401's budget back to its first
 * step, and a check that renewed the session takes the account check's back
 * there (backToFirstStep), so either may run again 30 seconds after its last.
 * A forced refresh that signed the phone out starts its budget again (the
 * next session is a new one). One at a time on each budget.
 *
 * On the monotonic clock (monotonic-clock.ts): a change of the phone's clock
 * neither reopens nor stretches the wait.
 */

export const FORCED_REFRESH_BACKOFF_MS: readonly number[] = [30_000, 5 * 60_000, 30 * 60_000];

/** The wait after `count` forced refreshes that did not sign out (0 for none). */
export function forcedRefreshWaitMs(count: number): number {
  if (count <= 0) return 0;
  return FORCED_REFRESH_BACKOFF_MS[Math.min(count, FORCED_REFRESH_BACKOFF_MS.length) - 1];
}

export interface ForcedRefreshBudget {
  /**
   * How long until the wait allows one (0: now). A refresh under way is not
   * counted: it answers the question itself.
   */
  waitMs(now?: number): number;
  /**
   * Takes the budget for one forced refresh: true when one may run now. The
   * caller then runs it and ALWAYS calls `ended`, whatever happened.
   */
  take(now?: number): boolean;
  /** The refresh taken above has ended; `signedOut`: the session is gone after it. */
  ended(signedOut: boolean, now?: number): void;
  /** A success under the session: the next wait is the first step's (30 s) again. */
  backToFirstStep(): void;
  /** Tests only. */
  resetForTests(): void;
}

export function createForcedRefreshBudget(): ForcedRefreshBudget {
  /** Forced refreshes since the steps last started again that did not sign out. */
  let kept = 0;
  /** When the last of those ended (monotonic milliseconds). */
  let lastEndedAt: number | null = null;
  let inFlight = false;

  const waitMs = (now: number = monotonicNow()): number => {
    if (lastEndedAt === null) return 0;
    return Math.max(0, lastEndedAt + forcedRefreshWaitMs(kept) - now);
  };

  return {
    waitMs,
    take(now: number = monotonicNow()): boolean {
      if (inFlight || waitMs(now) > 0) return false;
      inFlight = true;
      return true;
    },
    ended(signedOut: boolean, now: number = monotonicNow()): void {
      inFlight = false;
      if (signedOut) {
        kept = 0;
        lastEndedAt = null;
        return;
      }
      kept += 1;
      lastEndedAt = now;
    },
    backToFirstStep(): void {
      kept = Math.min(kept, 1);
    },
    resetForTests(): void {
      kept = 0;
      lastEndedAt = null;
      inFlight = false;
    },
  };
}

/** The 401's answer (account-eviction.ts answerUnauthorized). */
export const unauthorizedRefreshBudget = createForcedRefreshBudget();

/** The account check (set-up-inputs-source.ts checkAccountNow). */
export const accountCheckRefreshBudget = createForcedRefreshBudget();

/** How many requests the server has answered with success under the session (this run). */
let authenticatedAnswers = 0;

/**
 * A request answered with success under the session's own bearer (api.ts):
 * the 401's budget is back at its first step.
 */
export function noteAuthenticatedAnswer(): void {
  authenticatedAnswers += 1;
  unauthorizedRefreshBudget.backToFirstStep();
}

/** The count noteAuthenticatedAnswer keeps: a retry scheduled before a success is not needed. */
export function authenticatedAnswerCount(): number {
  return authenticatedAnswers;
}

/** Tests only. */
export function resetForcedRefreshBudgetsForTests(): void {
  unauthorizedRefreshBudget.resetForTests();
  accountCheckRefreshBudget.resetForTests();
  authenticatedAnswers = 0;
}
