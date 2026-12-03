import {
  classifyAuthProbe,
  shouldProbeAfterFailure,
  type AuthProbeResult,
} from './account-disabled-probe';
import { authenticatedAnswerCount, unauthorizedRefreshBudget } from './forced-refresh-budget';

import type { AccountGateState, DisableEvidence } from './account-disabled-state';

/**
 * What happens to a device whose account was just confirmed disabled, and the
 * bus that lets a non-React caller (the API helper's 401 path) ask for it.
 *
 * Kept pure — every side effect arrives as an injected step — because this is
 * the one sequence that must not be half-done, and the vitest environment here
 * cannot load react-native. The wiring lives in use-account-gate.ts.
 */

export interface EvictionSteps {
  /** Abort requests already on the wire. */
  cancelRequests: () => void | Promise<void>;
  /** Local-scope sign-out: drops the session from secure storage. */
  signOutLocal: () => void | Promise<void>;
  /**
   * Wipe the account-scoped SQLite cache. The offline outbox is REJECTED rather
   * than deleted (see use-account-gate.ts): terminal, so it can never replay
   * after a re-enable, but preserved, so the operator's queued work leaves a
   * record instead of disappearing without explanation.
   */
  clearCaches: () => void | Promise<void>;
  /** Drop the account-scoped keys in AsyncStorage (active org, warehouse). */
  clearAccountStorage: () => void | Promise<void>;
  /** Reset the protected navigation stack back to the auth group. */
  resetNavigation: () => void | Promise<void>;
}

export type EvictionStep = keyof EvictionSteps;

/**
 * The one safe order.
 *
 * Requests are cancelled BEFORE credentials are cleared, so nothing lands
 * afterwards and repopulates a cache we are about to wipe. Credentials go next,
 * because that is what actually ends the session. Caches and account-scoped
 * storage follow. Navigation is reset LAST, so no protected screen renders
 * against half-cleared state on its way out.
 */
export const EVICTION_STEP_ORDER: readonly EvictionStep[] = [
  'cancelRequests',
  'signOutLocal',
  'clearCaches',
  'clearAccountStorage',
  'resetNavigation',
];

/**
 * Runs the eviction. FAIL-SAFE, not fail-fast: the account is already disabled
 * and the gate flag is already set, so a Keychain rejection while clearing
 * credentials must not leave the caches, the outbox and the navigation stack
 * behind. Never rejects; returns the steps that failed so the caller can log.
 */
export async function runAccountEviction(steps: EvictionSteps): Promise<EvictionStep[]> {
  const failed: EvictionStep[] = [];
  for (const step of EVICTION_STEP_ORDER) {
    try {
      await steps[step]();
    } catch (e) {
      failed.push(step);
      console.warn(`[account-eviction] ${step} failed`, e);
    }
  }
  return failed;
}

/**
 * MAY THE EVICTION RUN? — the precondition, and the one question it answers.
 *
 * The eviction is destructive in a way nothing else in this app is: it
 * terminally rejects THIS DEVICE's offline outbox (real, unsent warehouse work)
 * and wipes the SQLite cache. It used to hang off nothing but the transition
 * into `disabled`, and one of the paths into that transition is a FAILED
 * sign-in — GoTrue evaluates the ban BEFORE the password, so `user_banned`
 * comes back for any password at all. Anyone who could reach the sign-in screen
 * and knew one disabled colleague's email could therefore destroy whatever was
 * queued on the device, with no credentials whatsoever. And after "Use password
 * instead" on the biometric lock (signOutToFallback, which deliberately does
 * NOT wipe), what is queued routinely belongs to a different, healthy user.
 *
 * So the verdict has to say whose it is. Only 'session' evidence — a probe of
 * the session this device holds, or an eviction broadcast corroborated by one —
 * may evict. A verdict typed at the sign-in screen raises the SCREEN and
 * nothing more. Unattributed fails closed.
 */
export function shouldRunEviction(input: {
  state: AccountGateState;
  evidence: DisableEvidence | null;
  alreadyEvicting: boolean;
}): boolean {
  if (input.state !== 'disabled') return false;
  if (input.alreadyEvicting) return false;
  return input.evidence === 'session';
}

/**
 * WHICH ACCOUNT IS BEING EVICTED? The eviction rejects that account's queued
 * work (and legacy rows) and nothing else: on a shared phone the outbox also
 * holds work queued by OTHER accounts, held for them until they sign in here
 * again, which a colleague's disable must neither reject nor delete (owner
 * decision D4).
 *
 * Read BEFORE the eviction's own local sign-out, in this order:
 *   1. the session still stored on the device: 'session' evidence is a probe
 *      of exactly that session;
 *   2. the account last seen holding the session this run (session-scope.ts):
 *      a probe that answered 'signed-out' has already dropped the session by
 *      the time the verdict lands;
 *   3. the remembered identity (remembered-identity.ts): after a relaunch the
 *      revoked session is gone before any of this runs, and a sign-in
 *      rejection earns 'session' evidence only by matching this record.
 * Null when none of them names an account. The caller then falls back to the
 * whole device, the only way to be sure the disabled account's work never
 * replays after a re-enable, and says so in the log.
 */
export function evictedAccountId(candidates: {
  storedSessionUserId: string | null;
  lastSeenUserId: string | null;
  rememberedUserId: string | null;
}): string | null {
  return (
    candidates.storedSessionUserId ?? candidates.lastSeenUserId ?? candidates.rememberedUserId ?? null
  );
}

/**
 * Does this auth event mean the device LOST a session, as opposed to simply not
 * having one?
 *
 * auth-js hands every new subscriber an INITIAL_SESSION event, with a NULL
 * session on a device that has never signed in (`callback('INITIAL_SESSION',
 * null)` in GoTrueClient). Latching the signed-out destination on `!session`
 * therefore fired on a FRESH INSTALL, and `/(auth)/welcome` — the marketing and
 * first-run screen — became unreachable at launch for every user.
 *
 * A genuinely revoked session is distinguishable: auth-js drops it inside its
 * own initialize() through `_removeSession()`, which notifies SIGNED_OUT. On a
 * relaunch that event is the only trace the device has that it ever held a
 * session, so it is the one — and the only one — that latches.
 */
export function isInvoluntarySessionEnd(event: string, hasSession: boolean): boolean {
  if (hasSession) return false;
  return event === 'SIGNED_OUT';
}

/**
 * The background re-probe schedule for the `unverified` gate.
 *
 * `unverified` (a GoTrue 5xx: the identity server could not answer) used to
 * replace the entire app with a retry button, which cut an offline-first
 * warehouse phone off from its own SQLite cache and its own outbox — the two
 * things built to work without a server — for as long as the incident lasted.
 * It is now a background condition: the app runs on its cached session and
 * re-probes on this backoff until the answer lands. Only a DEFINITIVE disabled
 * verdict blocks.
 *
 * Short first (a 502 behind the auth load balancer clears in seconds), then
 * backing off so a long incident is not hammered by every device at once.
 */
export const UNVERIFIED_RETRY_DELAYS_MS: readonly number[] = [
  15_000,
  30_000,
  60_000,
  300_000,
];

export function unverifiedRetryDelayMs(attempt: number): number {
  const last = UNVERIFIED_RETRY_DELAYS_MS[UNVERIFIED_RETRY_DELAYS_MS.length - 1];
  if (!Number.isFinite(attempt) || attempt < 0) return UNVERIFIED_RETRY_DELAYS_MS[0];
  return UNVERIFIED_RETRY_DELAYS_MS[Math.floor(attempt)] ?? last;
}

/**
 * AsyncStorage keys that belong to the SIGNED-IN ACCOUNT rather than to the
 * device: the active org and the per-org active warehouse (use-workspace.ts's
 * ORG_STORAGE_KEY / WAREHOUSE_STORAGE_KEY, both under `workspace.`).
 *
 * Device-level preferences — the scanner tip, What's New — are deliberately
 * left alone: they say nothing about the account, and wiping them would
 * silently reset a shared warehouse device for whoever signs in next.
 */
export const ACCOUNT_SCOPED_STORAGE_PREFIXES: readonly string[] = ['workspace.'];

export function accountScopedStorageKeys(allKeys: readonly string[]): string[] {
  return allKeys.filter((k) => ACCOUNT_SCOPED_STORAGE_PREFIXES.some((p) => k.startsWith(p)));
}

/**
 * Maps a probe result onto a gate transition. `null` means "change nothing".
 *
 * The interesting case is 'unknown' — an offline device, an expired session,
 * any inconclusive answer. From `ok` or `disabled` it changes nothing: a blip
 * must never lock a working account out, and a disabled account that goes
 * offline must stay disabled. From `unverified` it RELEASES back to ok, because
 * that screen is blocking: an inconclusive answer is not evidence of a server
 * outage, and stranding an offline warehouse behind a retry button that can
 * never succeed is worse than anything the screen was protecting against.
 */
export function nextGateForProbe(
  current: AccountGateState,
  result: AuthProbeResult,
): AccountGateState | null {
  switch (result) {
    case 'disabled':
      return 'disabled';
    case 'active':
      return 'ok';
    case 'unavailable':
      return 'unverified';
    // 'signed-out' shares the 'unknown' arm deliberately. It is a statement
    // about this DEVICE's session, not about the account, and an ordinary
    // sign-out-everywhere from another device produces the identical code —
    // so promoting it to 'disabled' would tell a perfectly healthy user to
    // contact their administrator. What it does change is where the device
    // goes next; that is settleProbeResult's job, below.
    default:
      return current === 'unverified' ? 'ok' : null;
  }
}

/**
 * WHERE a signed-out device lands.
 *
 * The end-to-end run watched a disabled device end up on the generic marketing
 * screen — the one destination from which the user learns nothing and can do
 * nothing. A device that has just been told its session is gone should be asked
 * to SIGN IN, because signing in is the only remaining way to learn the truth:
 * GoTrue answers `user_banned` to a disabled user's password grant even though
 * it will not answer their probe. One extra tap, and it is honest — the device
 * genuinely does not know yet.
 */
export const AUTH_WELCOME_ROUTE = '/(auth)/welcome';
export const AUTH_SIGN_IN_ROUTE = '/(auth)/sign-in';

/**
 * A latch rather than React state, because the thing that SETS it (a probe, in
 * a plain module) and the thing that READS it (RootGate's redirect effect) are
 * racing the same `session -> null` transition. A state update would land in a
 * later render and the redirect would already have fired at the marketing
 * screen, producing a visible welcome→sign-in bounce.
 */
let sessionEndedPending = false;

export function markSessionEnded(): void {
  sessionEndedPending = true;
}

/**
 * Cleared when the device is demonstrably fine again — a healthy probe, or a
 * fresh sign-in. NOT cleared by reading the destination: see below.
 */
export function clearSessionEnded(): void {
  sessionEndedPending = false;
}

/**
 * The destination for a signed-out device. A PURE READ — deliberately not
 * read-and-clear.
 *
 * The read-and-clear version was wrong on the device and the simulator caught
 * it. RootGate's redirect effect depends on `segments`, which has not updated
 * by the time the effect re-runs after the first `replace`, so the effect fires
 * TWICE on one sign-out: the first call consumed the latch and asked for
 * sign-in, the second saw a spent latch and replaced it with the marketing
 * screen — the exact symptom being fixed, reintroduced one layer up. Observed
 * as `REPLACE {"name":"welcome"}` immediately after the correct one.
 *
 * Stable while signed out, therefore idempotent however many times the effect
 * runs. The latch is only ever raised by a probe, and probes only run when
 * there IS a session, so a device that has never lost one still gets the
 * marketing screen.
 */
export function signedOutRoute(): string {
  return sessionEndedPending ? AUTH_SIGN_IN_ROUTE : AUTH_WELCOME_ROUTE;
}

/**
 * Applies a probe verdict: the gate transition it implies, plus the one side
 * effect a verdict can carry. The effect is INJECTED so this file stays pure
 * and loadable in a vitest environment that cannot import react-native.
 *
 * The sign-out is explicit rather than left to gotrue-js's internal handling.
 * Relying on that is what produced the observed symptom: the session drained
 * away as a side effect somewhere below us, the app fell through the plain
 * `!session` redirect, and nobody had marked where it should go.
 */
export async function settleProbeResult(
  current: AccountGateState,
  result: AuthProbeResult,
  signOutLocal: () => Promise<void>,
): Promise<AccountGateState | null> {
  if (result === 'signed-out') {
    // Marked BEFORE the await: the sign-out is what makes RootGate's redirect
    // effect run, and the destination has to be decided by then.
    markSessionEnded();
    try {
      await signOutLocal();
    } catch (e) {
      // The Keychain can reject. The server-side session is gone either way, so
      // the routing still has to happen — this must not become a throw that
      // strands the user on a screen backed by a dead session.
      console.warn('[account-eviction] local sign-out after a dead session failed', e);
    }
  }
  return nextGateForProbe(current, result);
}

/**
 * Run one auth probe and apply everything it implies. The ONE way either caller
 * (the cold-launch hydrate, the 401 bus / revocation handler) should probe.
 *
 * THE ORDERING THIS EXISTS FOR. gotrue-js `await`s `_removeSession()` — which
 * notifies SIGNED_OUT — from INSIDE `getUser()`, before it returns. So the
 * app's session is already null, and RootGate's `!session` redirect has already
 * chosen a destination, while the probe call is still on the stack. Staking the
 * destination in the `.then()` is therefore unconditionally too late; a
 * simulator relaunch against a disabled account landed on the marketing screen
 * for exactly that reason, with a completely correct classifier.
 *
 * So the stake goes up BEFORE the call and comes down if the account turns out
 * to be fine. That cannot mis-route anyone: the only thing that consumes the
 * stake is a redirect that fires because the session is gone, and while a probe
 * is in flight the session can only go away if it was already dead.
 *
 * `probe` is injected (and never allowed to throw) so this stays pure enough to
 * test without react-native or a network.
 */
export async function probeAndSettle(
  current: AccountGateState,
  probe: () => Promise<unknown>,
  signOutLocal: () => Promise<void>,
): Promise<{ result: AuthProbeResult; gate: AccountGateState | null }> {
  markSessionEnded();
  let raw: unknown = null;
  try {
    raw = await probe();
  } catch {
    // A rejected probe is inconclusive, never evidence of anything.
    raw = null;
  }
  const result = classifyAuthProbe(raw as Parameters<typeof classifyAuthProbe>[0]);
  if (result !== 'signed-out') clearSessionEnded();
  const gate = await settleProbeResult(current, result, signOutLocal);
  return { result, gate };
}

/**
 * What a forced session refresh found (docket #598 A25, and its review):
 *   'live'    the server renewed the session;
 *   'gone'    the auth server refused it for good: a code in
 *             SESSION_INVALID_CODES (a banned user, a deleted user, a session
 *             or refresh token it no longer knows, or one already used, an
 *             invalid grant), auth-js's AuthSessionMissingError (the server's
 *             session_not_found, which auth-js rethrows without a code, or no
 *             session left to refresh), or any other refusal auth-js does not
 *             retry that carries a 4xx status other than 429;
 *   'unknown' everything else: no answer in time, a thrown call, a failure
 *             auth-js retries (AuthRetryableFetchError: no connection, a
 *             502/503/504), any 5xx, a 429, an answer with no status (an HTML
 *             page). Nothing is decided on it here. auth-js itself removes
 *             the session on some of these (every refusal it does not retry,
 *             a 500 and a 429 among them), so every caller looks afterwards
 *             whether a session is still stored, and signs the phone out
 *             locally when none is (answerUnauthorized, checkAccountNow).
 *
 * Decided by the refresh's own answer, never by the user read: the auth
 * server answers the user read for a banned user while the access token
 * lives (the lab walk of 2026-11-21), which is why the probe alone said
 * 'active' to a disabled account. Codes and statuses only, never the
 * message: the auth server's sentences are not ours.
 */
export type ForcedRefreshResult = 'live' | 'gone' | 'unknown';

/** The auth server's codes for "this user or this session is no longer valid". */
export const SESSION_INVALID_CODES: ReadonlySet<string> = new Set([
  'user_banned',
  'user_not_found',
  'session_not_found',
  'session_expired',
  'refresh_token_not_found',
  'refresh_token_already_used',
  'invalid_grant',
]);

export function classifyForcedRefresh(
  res:
    | {
        // refreshSession's answer; only `session` and the error are read.
        data?: { session?: unknown; user?: unknown } | null;
        error?: { name?: unknown; status?: unknown; code?: unknown; message?: unknown } | null;
      }
    | null
    | undefined,
): ForcedRefreshResult {
  if (!res) return 'unknown';
  const error = res.error;
  if (!error) return res.data?.session ? 'live' : 'unknown';
  // auth-js retries these itself: no connection, a 502/503/504.
  if (error.name === 'AuthRetryableFetchError') return 'unknown';
  if (error.name === 'AuthSessionMissingError') return 'gone';
  if (typeof error.code === 'string' && SESSION_INVALID_CODES.has(error.code)) return 'gone';
  const status = error.status;
  // Any other refusal: a 4xx but a 429 is for good; a 5xx, a 429 or no
  // status says nothing about this session.
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429
    ? 'gone'
    : 'unknown';
}

/** What the device holds now, read without a refresh (supabase.ts readDeviceAuthSession). */
export interface StoredSessionRead {
  present: boolean;
  userId: string | null;
}

export interface UnauthorizedAnswerDeps {
  /** The gate's own user read; it applies its own verdict. */
  probe: () => Promise<AuthProbeResult>;
  current: () => AccountGateState;
  refresh: () => Promise<unknown>;
  signOutLocal: () => Promise<void>;
  /** The session stored on the device, read without a refresh. */
  storedSession: () => Promise<StoredSessionRead>;
  /** Applies a gate this answer settles on (the scheduled retry has no caller to return to). */
  applyGate: (gate: AccountGateState) => void;
}

/** The one retry a 401 refused by the budget waits for (null: none). */
let unauthorizedRetry: ReturnType<typeof setTimeout> | null = null;

/**
 * THE 401 BUS'S ANSWER (docket #598 A25, and its review). A 401 from our API
 * is the prompt; the user read (`probe`, the gate's own, applied as before)
 * comes first. When it says the account is 'active', ONE session refresh is
 * forced, whatever the 401's body says: the web API answers every 401 with
 * the same body (`{ error: 'unauthenticated' }` or `{ error: 'unauthorized'
 * }`, lib/auth/api-context.ts withApiContext returning null), whether the
 * session is not valid, the account is disabled, the workspace named in
 * X-Organization-Id is not one of the account's, or the session still owes
 * its authenticator code; nothing in it tells them apart, so nothing is
 * narrowed on it. What bounds it is its own budget (forced-refresh-budget.ts
 * unauthorizedRefreshBudget: 30 s, then 5 min, then 30 min across repeats
 * with no success under the session in between), never the account check's.
 * A 401 the budget refuses is not dropped: ONE retry is scheduled for when
 * the window opens. It runs only while the same account is still signed in
 * and no request has been answered with success under the session since.
 *
 * The refresh's answer decides (classifyForcedRefresh), and the stored
 * session is read after it in every case:
 *   - 'gone', or no session stored any more (auth-js removed it, as it does
 *     on a 500 or a 429): the phone is signed out at once through the local
 *     sign-out, marked as a session that ended (the sign-in screen, where a
 *     password grant learns the truth). The queue is kept, as on every
 *     involuntary sign-out; the eviction at the next sign-in parks a
 *     disabled account's;
 *   - otherwise nothing is decided here.
 * One call per 401 burst: notifyUnauthorized forwards at most one per
 * PROBE_MIN_INTERVAL_MS, and a 403 (a permission answer) or a network
 * failure is never forwarded.
 *
 * The session-ended latch goes up BEFORE the refresh, for the reason
 * probeAndSettle gives: auth-js removes a refused session from INSIDE the
 * call, and the redirect must find the destination decided by then. It comes
 * down again only while a session is still stored.
 */
export async function answerUnauthorized(deps: UnauthorizedAnswerDeps): Promise<{
  probe: AuthProbeResult;
  refresh: ForcedRefreshResult | null;
  gate: AccountGateState | null;
}> {
  const probe = await deps.probe();
  if (probe !== 'active') return { probe, refresh: null, gate: null };
  const budget = unauthorizedRefreshBudget;
  if (!budget.take()) {
    const wait = budget.waitMs();
    // Refused by the wait (not by a refresh already under way, which answers
    // this one too): one retry when the window opens.
    if (wait > 0) await scheduleUnauthorizedRetry(deps, wait);
    return { probe, refresh: null, gate: null };
  }
  let signedOut = false;
  try {
    markSessionEnded();
    let raw: unknown = null;
    try {
      raw = await deps.refresh();
    } catch {
      // A rejected refresh is inconclusive, never evidence of anything.
      raw = null;
    }
    const refresh = classifyForcedRefresh(raw as Parameters<typeof classifyForcedRefresh>[0]);
    // Unreadable storage counts as a session still stored: nothing is decided on it.
    const present =
      refresh !== 'gone' &&
      (await deps.storedSession().then(
        (s) => s.present,
        () => true,
      ));
    if (!present) {
      signedOut = true;
      const gate = await settleProbeResult(deps.current(), 'signed-out', deps.signOutLocal);
      if (gate) deps.applyGate(gate);
      return { probe, refresh, gate };
    }
    clearSessionEnded();
    return { probe, refresh, gate: null };
  } finally {
    budget.ended(signedOut);
  }
}

/** Schedules the one retry (answerUnauthorized), unless one is already waiting. */
async function scheduleUnauthorizedRetry(deps: UnauthorizedAnswerDeps, waitMs: number) {
  if (unauthorizedRetry) return;
  const forUser = await deps.storedSession().then(
    (s) => (s.present ? s.userId : null),
    () => null,
  );
  if (!forUser || unauthorizedRetry) return;
  const answeredBefore = authenticatedAnswerCount();
  unauthorizedRetry = setTimeout(() => {
    unauthorizedRetry = null;
    void (async () => {
      // A request answered with success since: the session works, nothing to retry.
      if (authenticatedAnswerCount() !== answeredBefore) return;
      const now = await deps.storedSession().catch(() => null);
      // Signed out, or another account signed in, meanwhile: not this one's.
      if (!now?.present || now.userId !== forUser) return;
      try {
        await answerUnauthorized(deps);
      } catch (e) {
        console.warn('[account-eviction] scheduled 401 answer failed', e);
      }
    })();
  }, waitMs);
}

/**
 * The verdict for a TARGETED revocation broadcast, and the only place the
 * broadcast's reason is allowed to matter.
 *
 * `user:{id}:sessions` is a PUBLIC realtime channel — broadcast.ts posts with
 * `private: false` — so anyone holding the shipped anon key and a user's uuid
 * can forge a payload on it. Since S5 a forged message about a live session
 * changes nothing at all: the listener asks the Auth server first and goes on
 * only when the session is gone (use-session-revocation.ts, session-check.ts),
 * so this gate is the second line. Letting a forged `reason` alone raise the
 * disabled gate would hand them the eviction, and the eviction TERMINALLY
 * REJECTS the device's offline outbox: real, unsent warehouse work, destroyed
 * by an unauthenticated message.
 *
 * So the two halves are split by what each can be trusted for. The BROADCAST
 * says what happened; the PROBE corroborates that it happened. A forged disable
 * aimed at a live session is refused, because getUser() still resolves the
 * user (and the listener's own check has already found it live and stopped).
 * On a real disable the corroboration is free and already paid for: the server
 * revokes before it broadcasts, so the probe that follows necessarily answers
 * 'signed-out'.
 *
 * `null` means "not a disable — handle it as an ordinary revocation".
 */
export function gateForRevocation(
  claimsDisable: boolean,
  probe: AuthProbeResult,
): 'disabled' | null {
  // GoTrue said so outright. That outranks anything on a public channel.
  if (probe === 'disabled') return 'disabled';
  if (claimsDisable && probe === 'signed-out') return 'disabled';
  return null;
}

/**
 * One getUser() round trip per burst. When a session dies, every mounted screen
 * 401s at once; without this the app would answer a dead session with a dozen
 * identical probes.
 */
export const PROBE_MIN_INTERVAL_MS = 30_000;

export function shouldRunProbeNow(
  now: number,
  lastProbeAt: number | null,
  minIntervalMs: number = PROBE_MIN_INTERVAL_MS,
): boolean {
  if (lastProbeAt === null) return true;
  // A clock that jumped backwards must not wedge the probe shut.
  if (now < lastProbeAt) return true;
  return now - lastProbeAt >= minIntervalMs;
}

/**
 * A probe must be BOUNDED. React Native's fetch has no default timeout and
 * neither does gotrue-js, so a captive portal that accepts the connection and
 * never answers would leave the caller waiting forever — and one of those
 * callers is the force-logout path.
 */
export const PROBE_TIMEOUT_MS = 8_000;

export function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    void work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

let unauthorizedHandler: (() => void) | null = null;
let lastNotifiedAt: number | null = null;

/**
 * Registered once by RootGate. api.ts calls `notifyUnauthorized` from a plain
 * module, so this indirection is what lets a 401 anywhere in the app reach the
 * React-side probe without api.ts importing supabase, the router or the DB.
 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/**
 * Called on every failed response. Filters to 401 (a 403 is a permission
 * answer, not an identity one), throttles, and never lets a handler failure
 * escape into the request path it was called from.
 */
export function notifyUnauthorized(err: unknown, now: number = Date.now()): void {
  if (!shouldProbeAfterFailure(err)) return;
  // No handler mounted yet — do NOT burn the window, or the first 401 after
  // launch would silence the first real probe.
  if (!unauthorizedHandler) return;
  if (!shouldRunProbeNow(now, lastNotifiedAt)) return;
  lastNotifiedAt = now;
  try {
    unauthorizedHandler();
  } catch (e) {
    console.warn('[account-eviction] unauthorized handler failed', e);
  }
}

/** Test-only. */
export function __resetUnauthorizedBusForTests(): void {
  unauthorizedHandler = null;
  lastNotifiedAt = null;
  if (unauthorizedRetry) clearTimeout(unauthorizedRetry);
  unauthorizedRetry = null;
}

/** Test-only. */
export function __resetSessionEndedForTests(): void {
  sessionEndedPending = false;
}
