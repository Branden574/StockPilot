import AsyncStorage from '@react-native-async-storage/async-storage';

import { classifyForcedRefresh, PROBE_TIMEOUT_MS, withTimeout } from './account-eviction';
import { forcedRefreshEnded, takeForcedRefresh } from './forced-refresh-budget';
import { handOverLiveUser } from './mfa-reconcile';
import { noteSavedHoldWorkspace } from './set-up-hold';
import {
  beginSetUpRead,
  membershipAnswerStands,
  noteAccountLive,
  noteServerReadUser,
  noteSetUpReadOutcome,
  readSetUpInputsForHold,
  registerAccountCheck,
  registerSetUpInputsSource,
} from './set-up-inputs';
import { readDeviceAuthSession, supabase } from './supabase';
import { loadOrgs } from './use-workspace';
import { readSavedWorkspace } from './workspace-keys';

/**
 * Connects set-up-inputs.ts (a leaf) to the app: AsyncStorage for the saved
 * inputs, the read the queued-work hold and the holding screen ask for, and
 * the account check the drains ask for; and set-up-hold.ts to the saved
 * workspace. Called once by use-sync.ts, which the root layout loads at start.
 */

/** How long the membership read waits, as a workspace load does (use-workspace.ts). */
const MEMBERSHIP_READ_TIMEOUT_MS = 15_000;

/**
 * The account's factor list from the server, then its memberships with each
 * workspace's policy (loadOrgs hands those to set-up-inputs.ts). Both
 * bounded: React Native's fetch has no timeout, and a read that never ended
 * would stop every later one. The user is handed to the code gate's
 * reconcile too (mfa-reconcile.ts), as every server read of the user is.
 *
 * How it ended is recorded for the holding screen: loadOrgs records an
 * answer or a failure itself; here, a user read that failed (for
 * `forUserId`, the account the screen reads for) and a membership read that
 * did not end in time. The number is taken before any request starts.
 */
async function readSetUpInputsNow(forUserId?: string | null): Promise<void> {
  const readSeq = beginSetUpRead();
  const answer = await withTimeout(
    supabase.auth.getUser().then(handOverLiveUser),
    PROBE_TIMEOUT_MS,
    null,
  );
  const user = answer && !answer.error ? answer.data.user : null;
  if (!user) {
    noteSetUpReadOutcome(forUserId, readSeq, answeredWithError(answer) ? 'failed' : 'no-answer');
    return;
  }
  noteServerReadUser(user, readSeq);
  const orgs = await withTimeout(loadOrgs(user.id), MEMBERSHIP_READ_TIMEOUT_MS, null);
  // A read that ended, answered or failed, is recorded by loadOrgs under its
  // own later number, which this one never replaces.
  if (orgs === null) noteSetUpReadOutcome(user.id, readSeq, 'no-answer');
}

/**
 * THE ACCOUNT CHECK (set-up-inputs.ts requestAccountCheck), asked for when a
 * membership answer listed no workspace at all (docket B170 N7): is this a
 * live account removed from every workspace, or a disabled one? Until it
 * has run, that answer removes nothing ("could not check"). The user read
 * cannot tell (the auth server answers it for a banned user while the access
 * token lives); a session refresh can. It is a forced refresh, so it runs
 * only when the budget shared with the 401 answer allows one
 * (forced-refresh-budget.ts). One bounded refresh, numbered as it starts:
 *   - the server renews the session (account-eviction.ts
 *     classifyForcedRefresh 'live'): the account is live (noteAccountLive)
 *     and the answer stands as "removed"; the memberships are read once
 *     more, so the workspace load acts on it;
 *   - the server says the user or the session is not valid ('gone'): auth-js
 *     ends the session itself (SIGNED_OUT, which auth-context.tsx takes as an
 *     involuntary sign-out: the sign-in screen, the queue kept, what was read
 *     forgotten), and the eviction at the next sign-in parks a disabled
 *     account's rows;
 *   - anything else ('unknown': no answer, a 5xx, a 429): nothing is
 *     recorded and nothing is decided here; when auth-js removed the session
 *     anyway, the same involuntary sign-out follows. The next ask runs
 *     once the budget allows.
 */
async function checkAccountNow(): Promise<void> {
  if (!takeForcedRefresh()) return;
  let signedOut = false;
  try {
    const checkSeq = beginSetUpRead();
    const answer = await withTimeout(supabase.auth.refreshSession(), PROBE_TIMEOUT_MS, null);
    const result = classifyForcedRefresh(answer);
    const user = result === 'live' ? answer?.data.session?.user : null;
    if (user) {
      const waiting = !membershipAnswerStands(user.id);
      noteAccountLive(user.id, checkSeq);
      // An answer with no workspace that waited on this check stands now: one
      // more read, so the workspace load leaves the workspace (loadOrgs).
      if (waiting && membershipAnswerStands(user.id)) void readSetUpInputsForHold(user.id);
    }
    signedOut =
      result === 'gone' ||
      !(await readDeviceAuthSession().then(
        (stored) => stored.present,
        () => true,
      ));
  } finally {
    forcedRefreshEnded(signedOut);
  }
}

/** A user read the server answered with an error (auth-js gives a network failure status 0). */
function answeredWithError(answer: { error: unknown } | null): boolean {
  const status = (answer?.error as { status?: unknown } | null | undefined)?.status;
  return typeof status === 'number' && status > 0;
}

let connected = false;

/** Once per app run; later calls do nothing. */
export function connectSetUpInputs(): void {
  if (connected) return;
  connected = true;
  void registerSetUpInputsSource({ storage: AsyncStorage, read: readSetUpInputsNow });
  registerAccountCheck(checkAccountNow);
  // The workspace the holding screen checks before a workspace load shows one
  // (a cold start offline shows none).
  void readSavedWorkspace(AsyncStorage).then(noteSavedHoldWorkspace, () => undefined);
}
