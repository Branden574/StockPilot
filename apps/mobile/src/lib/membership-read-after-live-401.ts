import { monotonicNow } from './monotonic-clock';
import { holdWorkspaceFor, setUpHoldIn } from './set-up-hold';
import { readSetUpInputsForHold, setUpInputsReadInFlight } from './set-up-inputs';

import type { AuthProbeResult } from './account-disabled-probe';
import type { UnauthorizedSignal } from './account-eviction';

/**
 * A PHONE WHOSE MEMBER WAS REMOVED FROM THE WORKSPACE IT SHOWS LEAVES IT BY
 * ITSELF. Besides the reads at sign-in, a cold launch, the return to the
 * foreground, the connection coming back, a workspace switch, the holding
 * screen's Check again and Home's pull, the membership is read once after a
 * plain 401 that the account probe finds live.
 *
 * A plain 401 already asks for one account probe (account-eviction.ts). When
 * that probe answers 'active' the 401 was neither a dead session nor a
 * disabled account, so the membership is read once, through the read the app
 * already uses (set-up-inputs.ts readSetUpInputsForHold, which runs
 * use-workspace.ts loadOrgs): that answer, and no code here, decides whether
 * the workspace is left (leaveRemovedWorkspace). A read that fails or cannot
 * answer leaves everything as it was. The ask has a throttle of its own, at
 * most once per MEMBERSHIP_READ_AFTER_401_MIN_INTERVAL_MS for each account
 * and workspace, and is never made while a membership read is already
 * running or while the could-not-check hold is up.
 */

export const MEMBERSHIP_READ_AFTER_401_MIN_INTERVAL_MS = 5 * 60_000;

const askedAt = new Map<string, number>();

/** True when a membership read was started. */
export function askForMembershipReadAfterLive401(
  userId: string | null,
  now: number = monotonicNow(),
): boolean {
  if (!userId) return false;
  const orgId = holdWorkspaceFor(userId);
  // No workspace shown for this account: nothing to leave.
  if (!orgId) return false;
  if (setUpHoldIn(userId, orgId) === 'unknown') return false;
  if (setUpInputsReadInFlight()) return false;
  const key = `${userId}\u0000${orgId}`;
  const last = askedAt.get(key);
  if (last !== undefined && now - last < MEMBERSHIP_READ_AFTER_401_MIN_INTERVAL_MS) return false;
  askedAt.set(key, now);
  void readSetUpInputsForHold(userId).catch(() => undefined);
  return true;
}

/** What the phone does with a 401 the bus let through (use-account-gate.ts). */
export async function afterUnauthorized(
  signal: UnauthorizedSignal,
  deps: {
    signOutDisabledAccount: (userId: string) => unknown;
    probe: () => Promise<AuthProbeResult>;
    askForMembershipRead: (userId: string | null) => unknown;
  },
): Promise<void> {
  if (signal.accountDisabled && signal.userId) {
    await deps.signOutDisabledAccount(signal.userId);
    return;
  }
  const result = await deps.probe();
  if (result === 'active') deps.askForMembershipRead(signal.userId);
}

/** Test-only. */
export function resetMembershipReadAfter401ForTests(): void {
  askedAt.clear();
}
