/**
 * WHY THE PHONE WAS SIGNED OUT, SAID ON THE SIGN-IN SCREEN (the phone
 * follow-up, 2026-12; walk N Unexpected 6: "A disable signs the person out
 * with no sentence. The app goes straight to the sign-in form. The reason
 * shows only when they try to sign in again").
 *
 * Set only by account-disabled-sign-out.ts, and only as it signs out the
 * account the server said is disabled (a 401 whose body names it
 * `account_disabled` for the request's own verified token, or the account's
 * own profile row carrying `disabled_at`), with the session stored on the
 * phone still that account's. The words are core's ACCOUNT_DISABLED_MESSAGE,
 * the web's and the phone's own for a disabled account. Nothing about a
 * password or an email: a wrong password still gets the server's own answer,
 * never this.
 *
 * The sign-in screen shows it until the person signs in again (Sign in or
 * Face ID clears it) or leaves the screen. Memory only: a relaunch starts
 * without it, as a relaunch of a disabled account meets the disabled screen.
 *
 * Dependency-free on purpose: tests import it under every mock.
 */

let notice: string | null = null;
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
  if (notice === text) return;
  notice = text;
  changed();
}

/** What the sign-in screen says before anything is typed; null for nothing. */
export function signInNotice(): string | null {
  return notice;
}

/** Said, or no longer true: the sign-in screen stops saying it. */
export function clearSignInNotice(): void {
  if (notice === null) return;
  notice = null;
  changed();
}

/** Told after every change (React.useSyncExternalStore). */
export function subscribeSignInNotice(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
