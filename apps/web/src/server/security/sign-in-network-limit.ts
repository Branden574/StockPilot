import 'server-only';

/**
 * How often a sign-in from a listed anonymizing-network address is recorded,
 * decided in this instance's memory (record only, so a few lost to a cold
 * instance or a second instance are acceptable):
 *   - per account: at most ONE event per SIGN_IN_NETWORK_ACCOUNT_WINDOW_MS
 *     (lib/auth/login-device.ts asks before it writes anything);
 *   - per organization: at most ONE row per SIGN_IN_NETWORK_ORGANIZATION_WINDOW_MS
 *     (server/security/sign-in-alert-events.ts asks for each organization).
 * So in one instance this reason takes at most one of an organization's
 * waiting keys in the recorder's buffer (events.ts
 * MAX_WAITING_KEYS_PER_ORGANIZATION) and at most one row of its minute in the
 * database (0472's minute cap of 60), and is never what fills either.
 *
 * The maps are bounded: past SIGN_IN_NETWORK_MAX_KEYS keys the oldest key is
 * forgotten first (its account or organization may then be recorded again
 * sooner, never more often than once a window per instance afterwards).
 * Never throws.
 */

export const SIGN_IN_NETWORK_ACCOUNT_WINDOW_MS = 60 * 60_000;
export const SIGN_IN_NETWORK_ORGANIZATION_WINDOW_MS = 60_000;
export const SIGN_IN_NETWORK_MAX_KEYS = 5_000;

const KEY = Symbol.for('stockpilot.sign-in-network-limit.v1');
const last: Map<string, number> = ((globalThis as { [KEY]?: Map<string, number> })[KEY] ??= new Map());

/** True when `key` may be recorded now (and takes its window), false when it was recorded within the window. */
export function takeSignInNetworkSlot(key: string, windowMs: number, now: number = Date.now()): boolean {
  try {
    const at = last.get(key);
    if (at !== undefined && now - at < windowMs) return false;
    last.delete(key);
    while (last.size >= SIGN_IN_NETWORK_MAX_KEYS) {
      const oldest = last.keys().next().value;
      if (oldest === undefined) break;
      last.delete(oldest);
    }
    last.set(key, now);
    return true;
  } catch {
    return false;
  }
}

/** For tests only. */
export function resetSignInNetworkLimitForTests(): void {
  last.clear();
}

/** For tests only: how many keys are held. */
export function signInNetworkLimitSizeForTests(): number {
  return last.size;
}
