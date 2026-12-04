import { ACCOUNT_DISABLED_MESSAGE } from '@stockpilot/core';

import { type AuthProbeResult, classifyAuthProbe } from './account-disabled-probe';
import {
  type AccountGateState,
  getAccountGateState,
  setAccountGateState,
} from './account-disabled-state';
import {
  gateForRevocation,
  nextGateForProbe,
  probeAndSettle,
  signOutForDisabledAnswer,
} from './account-eviction';
import { decodeJwtPayload } from './mfa-level';
import { ownProfileAnswer } from './own-profile-read';
import {
  createDisabledAtRefusalCheck,
  createRefusalNotice,
  REFUSAL_NOTICE_PENDING_MS,
  type SessionRefusalCheck,
} from './session-refusal';
import { clearSignInNotice, expectSignInNotice, noteSignInNotice } from './sign-in-notice';
import {
  fetchOwnProfile,
  readDeviceAuthSession,
  readDeviceSessionTokens,
  supabase,
} from './supabase';

/**
 * The device side of account-eviction.ts signOutForDisabledAnswer: the
 * session stored on the device (read without a refresh), the gate, and a
 * local sign-out. Used by the 401 bus (use-account-gate.ts, a 401 whose body
 * names a disabled account) and by the account check
 * (set-up-inputs-source.ts, the account's own profile row says disabled).
 *
 * One at a time: a second answer while one is signing out waits for it and
 * gets its result. Resolves true when it signed the phone out. Never throws.
 *
 * The sign-in screen it lands on says why (sign-in-notice.ts, core's
 * ACCOUNT_DISABLED_MESSAGE): kept just before the local sign-out, which runs
 * only while the session stored on the phone is still `forUserId`'s, so an
 * answer that signs nobody out says nothing. The sentence kept is also what
 * sends the phone there (account-eviction.ts signedOutRoute), whatever has
 * become of the session-ended latch by the time the root gate redirects.
 */
let running: Promise<boolean> | null = null;

export function signOutDisabledAccount(forUserId: string): Promise<boolean> {
  if (running) return running;
  const work = (async () => {
    try {
      const { signedOut, gate } = await signOutForDisabledAnswer({
        forUserId,
        storedUserId: () =>
          readDeviceAuthSession().then((stored) => (stored.present ? stored.userId : null)),
        current: getAccountGateState,
        signOutLocal: async () => {
          // Before the sign-out: it is what routes to the sign-in screen.
          noteSignInNotice(ACCOUNT_DISABLED_MESSAGE);
          await supabase.auth.signOut({ scope: 'local' });
        },
      });
      if (gate) setAccountGateState(gate);
      return signedOut;
    } catch (e) {
      console.warn('[account-gate] sign-out for a disabled account failed', e);
      return false;
    }
  })();
  running = work;
  void work.finally(() => {
    if (running === work) running = null;
  });
  return work;
}

/**
 * When the auth server refuses the phone's session (its identity check on a
 * return to the app, a user read, a token refresh) in a way auth-js signs
 * the phone out on, auth-js does so itself, with no word from this module.
 * This check runs first, while the session is still stored
 * (session-refusal.ts): one read of the account's own profile row with that
 * session's own access token. When the row says the account is disabled and
 * the same session is still the one stored, the same sentence as
 * signOutDisabledAccount is held PENDING, and kept only on the SIGNED_OUT
 * that follows, with the session gone from the phone (settleRefusalNotice).
 * It never signs out: auth-js does, once, as before. Registered by the
 * AuthProvider (supabase.ts setSessionRefusalCheck).
 */
const refusalNotice = createRefusalNotice({
  storedSession: () => readDeviceSessionTokens(),
  note: () => noteSignInNotice(ACCOUNT_DISABLED_MESSAGE),
  // From the SIGNED_OUT on, the phone lands on the sign-in screen the
  // sentence is kept for, before the read confirming the sign-out answers.
  expect: expectSignInNotice,
  pendingMs: REFUSAL_NOTICE_PENDING_MS,
});

export const checkDisabledAtSessionRefusal: SessionRefusalCheck = createDisabledAtRefusalCheck({
  storedSession: () => readDeviceSessionTokens(),
  readOwnProfile: (userId, accessToken, signal) =>
    fetchOwnProfile(userId, accessToken, signal).then(ownProfileAnswer),
  notice: refusalNotice,
});

/**
 * Every auth event, from the AuthProvider's listener (auth-context.tsx): a
 * pending sentence is kept on its SIGNED_OUT, or dropped.
 */
export function settleRefusalNotice(event: string, hasSession: boolean): void {
  refusalNotice.onAuthEvent(event, hasSession);
}

/**
 * A deliberate sign-out (Sign out, which signs the account out everywhere;
 * the disabled screen's and the biometric lock's Sign out): the sentence
 * goes, a pending one with it, and no held answer keeps one until the
 * returned end is called, which clears it once more. The sign-in screen
 * still clears it when it is left (sign-in-notice.ts beginSignInVisit).
 */
export function beginDeliberateSignOut(): () => void {
  clearSignInNotice();
  const resume = refusalNotice.suppress();
  return () => {
    clearSignInNotice();
    resume();
  };
}

/**
 * The session a user read (GET /auth/v1/user) is made for: the account and
 * the session id (the access token's `session_id`, which a token refresh
 * keeps) of the session stored on the phone, read WITHOUT the auth lock or a
 * refresh (supabase.ts readDeviceSessionTokens). Taken by each caller before
 * it reads; null when none is stored or it cannot be read.
 */
export interface UserReadSubject {
  userId: string;
  sessionId: string | null;
}

/**
 * What is stored on the phone now: a session ('session', with its subject),
 * nothing ('none'), or a store that could not be read ('unreadable', a locked
 * Keychain), which decides nothing.
 */
type StoredNow =
  | { kind: 'session'; subject: UserReadSubject }
  | { kind: 'none' }
  | { kind: 'unreadable' };

async function readStoredNow(): Promise<StoredNow> {
  try {
    const stored = await readDeviceSessionTokens();
    if (!stored) return { kind: 'none' };
    const sid = decodeJwtPayload(stored.accessToken)?.session_id;
    return {
      kind: 'session',
      subject: { userId: stored.userId, sessionId: typeof sid === 'string' && sid ? sid : null },
    };
  } catch {
    return { kind: 'unreadable' };
  }
}

/** The stored session's subject; null when none is stored or it cannot be read (fail safe: nothing is done for null). */
export async function readUserReadSubject(): Promise<UserReadSubject | null> {
  const now = await readStoredNow();
  return now.kind === 'session' ? now.subject : null;
}

function sameSubject(a: UserReadSubject | null, b: UserReadSubject | null): boolean {
  return !!a && !!b && a.userId === b.userId && a.sessionId === b.sessionId;
}

/**
 * A user read made for some other purpose (a pull on Home's workspace read,
 * the return to the foreground, the code gate's reads, the factor re-reads),
 * whose answer the Auth server gave as "this session is gone" or "this
 * account is banned" (account-disabled-probe.ts classifyAuthProbe: a deleted
 * account's user_not_found, session_not_found, an expired or refused session;
 * user_banned). It goes the way the account probe's own answer goes
 * (use-account-gate.ts runProbe): probeAndSettle with this answer, so the
 * same one local sign-out lands on the sign-in screen, with no sentence of its
 * own. Any other answer (no answer, a server failure, a token the server
 * could not read) changes nothing (docket B159).
 *
 * Only for the session the read was made for (`subject`, taken before the
 * read): when the session stored now is another account's, or the same
 * account's next session, the answer is about a session that is no longer on
 * the phone and signs nobody out (the guard signOutForDisabledAnswer keeps
 * for a disabled answer, with the session id as well). No subject: nothing.
 *
 * One at a time: an answer that arrives while one settles waits for it, then
 * is checked against what is stored then, so a second "gone" finds the
 * session already gone and signs nothing out. A 'disabled' answer for the
 * session this function has just signed out still raises the disabled gate,
 * as the probe would have, with no second sign-out. Never throws.
 */
let settlingRefusedRead: Promise<void> | null = null;
/** The session this function last signed out. */
let lastSignedOut: UserReadSubject | null = null;

export function settleRefusedUserRead(
  answer: unknown,
  subject: UserReadSubject | null,
): Promise<void> {
  const verdict = classifyAuthProbe(answer as Parameters<typeof classifyAuthProbe>[0]);
  if (verdict !== 'signed-out' && verdict !== 'disabled') return Promise.resolve();
  if (!subject) return Promise.resolve();
  const prior = settlingRefusedRead;
  const work = (async () => {
    try {
      if (prior) await prior;
      if (sameSubject(await readUserReadSubject(), subject)) {
        const { gate } = await probeAndSettle(
          getAccountGateState(),
          async () => answer,
          async () => {
            await supabase.auth.signOut({ scope: 'local' });
          },
        );
        if (verdict === 'signed-out') lastSignedOut = subject;
        if (gate) setAccountGateState(gate);
        return;
      }
      // The session this function has just signed out, answered "disabled"
      // late: the gate is raised only while NO session is stored on the phone
      // (another account signed in meanwhile is never shown it), and with
      // 'sign-in' evidence, which raises the screen and never the eviction
      // (account-eviction.ts shouldRunEviction): it can never park or wipe
      // the queued work or caches of an account signed in since.
      // A store that cannot be read is "unknown": nothing. The session it
      // signed out is checked again after that read, so a sign-in that
      // landed meanwhile (forgetRefusedUserReadSignOut) raises nothing.
      if (verdict === 'disabled' && sameSubject(lastSignedOut, subject)) {
        const now = await readStoredNow();
        if (now.kind === 'none' && sameSubject(lastSignedOut, subject)) {
          const gate = nextGateForProbe(getAccountGateState(), 'disabled');
          if (gate) setAccountGateState(gate, 'sign-in');
        }
      }
    } catch (e) {
      console.warn('[account-gate] settling a refused user read failed', e);
    }
  })();
  settlingRefusedRead = work;
  void work.finally(() => {
    if (settlingRefusedRead === work) settlingRefusedRead = null;
  });
  return work;
}

/**
 * Every auth event, from the AuthProvider's listener (auth-context.tsx): a
 * sign-in (a new session) forgets the session settleRefusedUserRead last
 * signed out, so no late answer about it can raise anything afterwards.
 */
export function forgetRefusedUserReadSignOut(event: string): void {
  if (event === 'SIGNED_IN') lastSignedOut = null;
}

/** The account and session of a session object (its user and its access token's session_id). */
export function subjectOfSession(
  session: { user?: { id?: unknown } | null; access_token?: unknown } | null | undefined,
): UserReadSubject | null {
  const userId = session?.user?.id;
  if (typeof userId !== 'string' || !userId) return null;
  const token = typeof session?.access_token === 'string' ? session.access_token : null;
  const sid = decodeJwtPayload(token)?.session_id;
  return { userId, sessionId: typeof sid === 'string' && sid ? sid : null };
}

/**
 * For the account probe (use-account-gate.ts runProbe, the cold-launch probe in
 * auth-context.tsx): whether the session stored now is still the one the
 * probe was made for (`subject`, taken before it). The probe's local sign-out
 * and a 'disabled' gate (whose 'session' evidence arms the eviction) are
 * applied only then, so an answer about a session replaced meanwhile never
 * signs out or evicts the account signed in since.
 */
export async function stillTheSessionProbed(subject: UserReadSubject | null): Promise<boolean> {
  return sameSubject(await readUserReadSubject(), subject);
}

/**
 * A probe's settled answer (account-eviction.ts probeAndSettle), kept only
 * for the session it probed (`probed`, taken before the read), as both
 * account probes apply it (use-account-gate.ts runProbe, the cold-launch
 * probe in auth-context.tsx):
 *  - that session still stored: the answer and its gate change as they are;
 *  - nothing stored now (the probe's own sign-out, or the session ended
 *    while it was out): as they are, nobody else's session is on the phone;
 *  - another session stored, a store that cannot be read, or no session
 *    taken before the read: 'unknown' and no gate change at all, so an
 *    answer about a session replaced meanwhile never raises or lowers the
 *    gate (or arms the eviction) for the account signed in since.
 */
export async function forTheSessionProbed(
  probed: UserReadSubject | null,
  settled: { result: AuthProbeResult; gate: AccountGateState | null },
): Promise<{ result: AuthProbeResult; gate: AccountGateState | null }> {
  if (probed && (await probedSessionStands(probed))) return settled;
  return { result: 'unknown', gate: null };
}

/**
 * The probed session is still stored, or nothing is stored now; never for a
 * store that cannot be read, or with no session taken. Also asked by the
 * revocation listener right before its own local sign-out and alert
 * (use-session-revocation.ts).
 */
export async function probedSessionStands(probed: UserReadSubject | null): Promise<boolean> {
  if (!probed) return false;
  const now = await readStoredNow();
  if (now.kind === 'none') return true;
  return now.kind === 'session' && sameSubject(now.subject, probed);
}

/**
 * The revocation broadcast's verdict (use-account-gate.ts onSessionRevoked):
 * gateForRevocation over the probe's result, and only while the probed session
 * still stands (probedSessionStands), checked again right before the gate is
 * raised with 'session' evidence, which arms the eviction.
 */
export async function revocationRaisesDisabled(
  claimsDisable: boolean,
  result: AuthProbeResult,
  probed: UserReadSubject | null,
): Promise<boolean> {
  if (gateForRevocation(claimsDisable, result) !== 'disabled') return false;
  return probedSessionStands(probed);
}

/** Test-only. */
export function __resetRefusedUserReadForTests(): void {
  settlingRefusedRead = null;
  lastSignedOut = null;
}
