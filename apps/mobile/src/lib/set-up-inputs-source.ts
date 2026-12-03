import AsyncStorage from '@react-native-async-storage/async-storage';

import { signOutDisabledAccount } from './account-disabled-sign-out';
import { PROBE_TIMEOUT_MS, withTimeout } from './account-eviction';
import { readSessionForMembership, signedInSessionId } from './membership-read-session';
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

/** What the account check found (classifyOwnProfileRead). */
export type AccountCheckFinding = 'live' | 'disabled' | 'unknown';

/**
 * The account's own profile row as the check read it: `{ data, error }` from
 * `.maybeSingle()`, or null when no answer came in time.
 *   'live'     the row is this account's and `disabled_at` is null;
 *   'disabled' the row is this account's and `disabled_at` holds a time;
 *   'unknown'  anything else: no answer, an error (a refused or expired
 *              token, a 5xx), no row (a read that did not go out as this
 *              account reads none), another account's row, or a value of
 *              another type. Nothing is decided on it.
 */
export function classifyOwnProfileRead(
  res: { data?: unknown; error?: unknown } | null | undefined,
  userId: string,
): AccountCheckFinding {
  if (!res || res.error) return 'unknown';
  const row = res.data as { id?: unknown; disabled_at?: unknown } | null | undefined;
  if (!row || typeof row !== 'object' || row.id !== userId) return 'unknown';
  if (row.disabled_at === null) return 'live';
  return typeof row.disabled_at === 'string' && row.disabled_at ? 'disabled' : 'unknown';
}

/**
 * THE ACCOUNT CHECK (set-up-inputs.ts requestAccountCheck), asked for when a
 * membership answer listed no workspace at all (docket B170 N7): is this a
 * live account removed from every workspace, or a disabled one? Until it has
 * found the account live, that answer removes nothing ("could not check").
 *
 * ONE authenticated read, never a session refresh: the account's own profile
 * row (`user_profiles`, `id, disabled_at`), sent with the signed-in user's
 * own unexpired access token and no other (membership-read-session.ts, as the
 * membership read is), the same user still signed in, in the same session,
 * after it. Every account may read its own row, disabled or not
 * (user_profiles_select_self, 0003; `disabled_at` is in the column grant to
 * signed-in users, 0311 and 0402), and the database answers it without
 * asking the auth server. Not an /api/v1 read: the API refuses every account
 * that belongs to no workspace with a plain 401 (web
 * lib/auth/api-context.ts), live or disabled, so no endpoint can say "live"
 * for exactly the account this check is for.
 *   - 'live' (disabled_at null): the account is live (noteAccountLive) and
 *     the answer stands as "removed"; the memberships are read once more, so
 *     the workspace load acts on it;
 *   - 'disabled' (disabled_at set): the phone is signed out at once through
 *     the involuntary path, the queue kept (account-disabled-sign-out.ts);
 *   - 'unknown' (no answer, an error, no row): nothing is recorded and
 *     nothing is decided on it.
 * At most one at a time and one per ACCOUNT_CHECK_MIN_INTERVAL_MS
 * (requestAccountCheck).
 */
async function checkAccountNow(): Promise<void> {
  const userId = await readDeviceAuthSession().then(
    (stored) => (stored.present ? stored.userId : null),
    () => null,
  );
  if (!userId) return;
  const sent = await readSessionForMembership(userId);
  if (!sent) return;
  // Numbered as it starts: it speaks only for membership answers before it.
  const checkSeq = beginSetUpRead();
  const answer = await withTimeout(
    Promise.resolve(
      supabase
        .from('user_profiles')
        .select('id, disabled_at')
        // This token and no other: never the public key in its place.
        .setHeader('Authorization', `Bearer ${sent.accessToken}`)
        .eq('id', userId)
        .maybeSingle(),
    ),
    PROBE_TIMEOUT_MS,
    null,
  );
  // Signed out, or into another session, while the read was out: could not check.
  if ((await signedInSessionId(userId)) !== sent.sessionId) return;
  const finding = classifyOwnProfileRead(answer, userId);
  if (finding === 'live') {
    const waiting = !membershipAnswerStands(userId);
    noteAccountLive(userId, checkSeq);
    // An answer with no workspace that waited on this check stands now: one
    // more read, so the workspace load leaves the workspace (loadOrgs).
    if (waiting && membershipAnswerStands(userId)) void readSetUpInputsForHold(userId);
  } else if (finding === 'disabled') {
    await signOutDisabledAccount(userId);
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
