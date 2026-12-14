/**
 * WHY THE PHONE WAS SIGNED OUT, SAID ON THE SIGN-IN SCREEN (the phone
 * follow-up, 2026-12; walk N Unexpected 6: "A disable signs the person out
 * with no sentence. The app goes straight to the sign-in form. The reason
 * shows only when they try to sign in again").
 *
 * Set only by account-disabled-sign-out.ts, and only as the phone is signed
 * out of the account the server said is disabled (a 401 whose body names it
 * `account_disabled` for the request's own verified token, or the account's
 * own profile row carrying `disabled_at`), with the session stored on the
 * phone still that account's: as it signs out itself, or, when the auth
 * server refused the session and auth-js is about to sign out, after one
 * read of that row (session-refusal.ts; walk F1 step 3). The words are
 * core's ACCOUNT_DISABLED_MESSAGE,
 * the web's and the phone's own for a disabled account. Nothing about a
 * password or an email: a wrong password still gets the server's own answer,
 * never this.
 *
 * The sign-in screen shows it until the person signs in again (Sign in or
 * Face ID clears it, and so does any new session), taps Forgot password, or
 * leaves the screen (beginSignInVisit: the screen losing focus or unmounting
 * ends its visit). Memory only: a relaunch starts without it, as a relaunch
 * of a disabled account meets the disabled screen.
 *
 * WHERE THE PHONE LANDS follows it (walk F2 step 2): while it is kept, or on
 * its way, the root gate's redirect sends a signed-out phone to the sign-in
 * screen that says it, not to Welcome (account-eviction.ts signedOutRoute,
 * signInNoticeOwed below). Before, only the session-ended latch chose. A
 * Stack mounted again after a gate is not redirected and can still open on
 * Welcome (walk F3: after a stockpilot://welcome link earlier in the
 * process; signed-out-landing.test.ts header).
 *
 * Dependency-free on purpose: tests import it under every mock. Its one
 * import, monotonic-clock.ts, is a leaf.
 */

import { monotonicNow } from './monotonic-clock';

let notice: string | null = null;
/** When `notice` was kept (monotonicNow), so a visit counts only once it was there to see. */
let noticeAt = -Infinity;
/**
 * A sentence on its way: auth-js has just signed out a session the account
 * check found disabled, and the read confirming the session is gone has not
 * answered yet (session-refusal.ts createRefusalNotice). Never shown; only
 * where the phone lands reads it (signInNoticeOwed).
 */
let expected = false;
const listeners = new Set<() => void>();

function changed(): void {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // A listener's own failure is its own.
    }
  }
}

/** Keep `text` for the sign-in screen. */
export function noteSignInNotice(text: string): void {
  expected = false;
  if (notice === text) return;
  notice = text;
  noticeAt = monotonicNow();
  changed();
}

/** What the sign-in screen says before anything is typed; null for nothing. */
export function signInNotice(): string | null {
  return notice;
}

/** Said, or no longer true: the sign-in screen stops saying it (one on its way included). */
export function clearSignInNotice(): void {
  expected = false;
  if (notice === null) return;
  notice = null;
  changed();
}

/**
 * session-refusal.ts: a sentence is on its way (true), or no longer is
 * (false: kept by noteSignInNotice, or dropped). Not shown and tells nobody:
 * the sign-in screen draws only what is kept.
 */
export function expectSignInNotice(on: boolean): void {
  expected = on;
}

/**
 * Whether a signed-out phone owes the person the sentence: kept, or on its
 * way. Where it lands reads this (account-eviction.ts signedOutRoute), so the
 * sentence and the screen that says it never part.
 */
export function signInNoticeOwed(): boolean {
  return notice !== null || expected;
}

/** Told after every change (React.useSyncExternalStore). */
export function subscribeSignInNotice(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * A forced sign-out (the session was taken away: ended from another device,
 * signed out everywhere) says so on the sign-in screen, in the web's own
 * words (apps/web auth-page-notices.ts SESSION_ENDED_NOTICE, read by a test).
 * Kept the same way, so it clears when the person signs in, leaves the screen
 * after reading it, or signs out on purpose, and a relaunch starts without it,
 * as the web's notice goes with its address.
 */
export const SESSION_ENDED_MESSAGE =
  'You were signed out on this device. Sign in again to continue.';

/**
 * Kept for a SIGNED_OUT the app did not ask for (auth-context.tsx). A sentence
 * already kept or on its way (the disabled account's) is the more specific
 * one and stays.
 */
export function noteSessionEndedNotice(): void {
  if (signInNoticeOwed()) return;
  noteSignInNotice(SESSION_ENDED_MESSAGE);
}

/**
 * How long the sign-in screen must have been showing the notice before
 * leaving it ends the notice: long enough that the person was there to read
 * it. A visit shorter than this is the navigation itself, not the person: the
 * sign-out's own way to the sign-in screen can mount it and replace it at
 * once (the root gate's redirect in app/_layout.tsx runs again before the
 * route settles), and the screen that stays keeps the notice. A person who
 * leaves sooner than this meets it again on the next visit.
 */
export const SIGN_IN_NOTICE_SEEN_MS = 1_000;

/**
 * The sign-in screen came into focus: its visit starts now. The function
 * returned ends it (the screen lost focus or unmounted; useFocusEffect's
 * cleanup) and ends the notice with it, once the notice had been on this
 * visit's screen for SIGN_IN_NOTICE_SEEN_MS. Ending a visit twice does
 * nothing more.
 */
export function beginSignInVisit(): () => void {
  const from = monotonicNow();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    if (notice === null) return;
    if (monotonicNow() - Math.max(from, noticeAt) >= SIGN_IN_NOTICE_SEEN_MS) clearSignInNotice();
  };
}
