import 'server-only';

import { cache } from 'react';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { env } from '@/lib/env';
import { SESSION_HEADER_USER_EMAIL } from '@/lib/supabase/middleware';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

import { stepUpOwed } from '@stockpilot/core';

import { loadAccountStatus } from './account-status';
import { getServerSession, requireSession, type ServerSession } from './session';
import { carriesBridgeName } from './passkey-bridge-name';
import { readVerifiedSessionClaimsOf, type VerifiedSessionClaims } from './verified-claims';

/**
 * Platform-admin gate. Distinct from org-scoped roles (owner/admin/manager) —
 * a platform admin operates ABOVE any single org (the Super-Admin Console).
 *
 * The allowlist lives in the STOCKPILOT_PLATFORM_ADMIN_EMAILS env var as
 * a comma-separated list of lowercased emails. Empty / unset == no
 * platform admins (locked down by default). Kept as a DEPLOY-TIME allowlist
 * on purpose: no DB write can ever escalate an account to god-mode.
 */
export function isPlatformAdmin(email: string | null | undefined): boolean {
  if (!email) return false;
  const allowlist = env.STOCKPILOT_PLATFORM_ADMIN_EMAILS;
  if (!allowlist) return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return allowlist.split(',').includes(normalized);
}

/** The verified auth user of a request: who it is, and the factors GoTrue lists for it. */
interface VerifiedUser {
  id: string;
  email: string | null;
  /** GoTrue's own list for this user, from the same answer that named it. */
  factors: ReadonlyArray<{ status?: string | null; friendly_name?: string | null }>;
}

/**
 * The VERIFIED auth user of the current request (auth.getUser() validates the
 * session against the auth server): its id with its email, so the gates below
 * can hold the AAL2 claims to the same account whose email is allowlisted, and
 * its factors, so they can tell whether that account has an authenticator
 * without a second round trip. Cached per render, shared with getVerifiedEmail.
 */
const getVerifiedUser = cache(async (): Promise<VerifiedUser | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user) return null;
  return { id: data.user.id, email: data.user.email ?? null, factors: data.user.factors ?? [] };
});

/**
 * The VERIFIED auth email for the current request — read straight from the
 * Supabase Auth session (auth.getUser() validates against the auth server),
 * NOT from the `user_profiles.email` column.
 *
 * SECURITY: this distinction is load-bearing. RLS lets a user UPDATE their own
 * `user_profiles` row, so `session.email` (sourced from that column) is
 * attacker-controlled and MUST NOT be used for authorization — doing so let
 * any member rewrite their profile email to an allowlisted address and gain
 * god-mode. The allowlist check is gated on THIS function only. Cached per
 * render so repeated gate checks share one round-trip.
 */
export const getVerifiedEmail = cache(
  async (): Promise<string | null> => (await getVerifiedUser())?.email ?? null,
);

/**
 * Whether the current request is an allowlisted admin's: the VERIFIED auth
 * email is on the allowlist, and the session does not still owe that
 * account's authenticator code (owesStepUp below). The gate of the two
 * platform pages under /dashboard/admin, of the support-ticket triage action
 * and of "stop acting as", and what shows the platform links and the
 * impersonation banner.
 */
export async function currentUserIsPlatformAdmin(): Promise<boolean> {
  const admin = await verifiedPlatformAdmin();
  return admin !== null && !(await owesStepUp(admin)) && (await holdsNoRecordedBridge(admin));
}

/**
 * The verified user when its email is on the allowlist, else null.
 *
 * Never an account that holds a passkey bridge (plan 2.1 rule 21, review
 * 9.7): a bridge answer is a fresh `totp` entry and would pass the console's
 * step-up rule. Refused here when Auth lists a factor carrying the reserved
 * name (any status); refused by holdsNoRecordedBridge, which each gate asks
 * LAST (after its step-up check, so a refusal for the step-up reads nothing
 * more), when our table records a bridge for the account or cannot be read.
 * A table that does not exist yet (before migration 0475) records no bridge,
 * and no bridge can exist then: our server makes one only after 0475, and a
 * bridge is always a reserved-name factor, which the first check refuses on
 * its own.
 */
async function verifiedPlatformAdmin(): Promise<VerifiedUser | null> {
  const user = await getVerifiedUser();
  if (!user || !isPlatformAdmin(user.email)) return null;
  if (user.factors.some((f) => carriesBridgeName(f))) return null;
  return user;
}

/** Rule 21's table half: true only when our table reads and records no bridge for the account. */
async function holdsNoRecordedBridge(admin: VerifiedUser): Promise<boolean> {
  return (await consoleBridgeRecord(admin.id)) === 'none';
}

/**
 * Whether our table records a passkey bridge for `userId`: 'none', 'recorded'
 * or 'unreadable'. Read once per render (cache), like getVerifiedUser.
 */
const consoleBridgeRecord = cache(
  async (userId: string): Promise<'none' | 'recorded' | 'unreadable'> => {
    try {
      const { data, error } = await createAdminClient()
        .from('passkey_bridges')
        .select('factor_id')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) {
        const code = (error as { code?: unknown }).code;
        return code === 'PGRST205' || code === '42P01' ? 'none' : 'unreadable';
      }
      return data === null ? 'none' : 'recorded';
    } catch {
      return 'unreadable';
    }
  },
);

/**
 * LINK-VISIBILITY-ONLY variant of {@link currentUserIsPlatformAdmin} that
 * reads the middleware-verified email header instead of making a second
 * GoTrue round-trip (perf plan 2026-07-02 P1d / orders-new plan P6).
 *
 * TRUST CHAIN (security-reviewed, keep this comment in sync with
 * `src/lib/supabase/middleware.ts` + `src/proxy.ts`):
 *   1. The proxy matcher covers every /dashboard and /platform route, so
 *      no request reaches those layouts without `updateSession()` running.
 *   2. `updateSession()` sets `x-stockpilot-user-email` ONLY after
 *      cryptographically verifying the session (`auth.getClaims()` local
 *      ES256 verify, with an `auth.getUser()` network fallback), and
 *      unconditionally DELETES it otherwise — a client-supplied header can
 *      never survive.
 *   3. This is the exact trust level the entire org context already rides:
 *      `session.ts` sources the user id from the sibling
 *      `x-stockpilot-user-id` header.
 *
 * SCOPE: use this ONLY for cosmetic gating (the "Platform admin" link in
 * the dashboard account menu). Every real platform-admin gate —
 * `requirePlatformAdmin()` (pages) and `checkPlatformAdmin()` (actions) —
 * MUST keep the live `auth.getUser()` + AAL2 (+ fresh step-up) checks.
 */
export async function currentUserIsPlatformAdminFromRequestHeader(): Promise<boolean> {
  const h = await headers();
  return isPlatformAdmin(h.get(SESSION_HEADER_USER_EMAIL));
}

/**
 * The current session's claims, its access token verified (a local ES256
 * check, no Auth round trip; see lib/auth/verified-claims), or null, and only
 * as the session of `adminId`, the account whose verified email passed the
 * allowlist.
 *
 * The AAL2 and step-up checks below read `aal` and `amr` from THESE claims.
 * They used to read them from the cookie unchecked:
 * getAuthenticatorAssuranceLevel() decoded the stored token and read its
 * stored user object (auth-js logs that as insecure on a server client), and
 * the step-up read getSession()'s token and decoded `amr` from it. A cookie
 * whose token does not verify now reads as no session: not AAL2, no step-up.
 *
 * WHY THE ACCOUNT MUST MATCH (S43a review round 1). This read loads the cookie
 * session on a new client, after getVerifiedUser() loaded it on another, and a
 * load refreshes the session with the cookie's own refresh token when the
 * cookie's own `expires_at` says so. Both fields are the sender's to write: the
 * admin's password alone (an aal1 token) beside the refresh token of ANY
 * account with its own authenticator passed the fresh step-up with that other
 * account's claims. Claims of another account are null here.
 */
async function currentVerifiedClaims(adminId: string): Promise<VerifiedSessionClaims | null> {
  return readVerifiedSessionClaimsOf(await createClient(), adminId);
}

/**
 * Does the allowlisted account's session still owe its authenticator code?
 * The one rule (stepUpOwed in @stockpilot/core) that requireOrgContext() and
 * the API context apply to a member: an account with a verified factor counts
 * only on a session at aal2. An allowlisted account with no authenticator owes
 * nothing here; the console itself (requirePlatformAdmin) and every dangerous
 * action (requireStepUp) ask for aal2 outright.
 *
 * The factors are those of the getUser() answer that named the account, and
 * the level is read only when one of them is verified: a local signature
 * check, held to this same account (currentVerifiedClaims).
 */
async function owesStepUp(admin: VerifiedUser): Promise<boolean> {
  if (!stepUpOwed(admin.factors, null)) return false;
  return stepUpOwed(admin.factors, (await currentVerifiedClaims(admin.id))?.aal);
}

/**
 * Dangerous god-mode actions require an MFA assertion no older than this. A full
 * sign-in (which runs the MFA challenge) refreshes it; an AAL2 session whose
 * TOTP was asserted longer ago must re-authenticate. (#8 — "fresh step-up")
 */
const STEP_UP_MAX_AGE_SECONDS = 15 * 60;

/**
 * Pure: seconds since the most recent SECOND-FACTOR (totp/mfa) assertion in a
 * verified token's `amr` claim, relative to `nowSec`; null when it can't be
 * determined (no claim, no MFA entry, malformed). `amr` timestamps reflect when
 * the factor was ACTUALLY asserted and are NOT bumped by token refresh, so this
 * is true step-up freshness rather than "ever reached AAL2". Exported for tests.
 */
export function mfaAssertionAgeFromAmr(amr: unknown, nowSec: number): number | null {
  if (!Array.isArray(amr)) return null;
  const ts = (amr as Array<{ method?: unknown; timestamp?: unknown } | null>)
    .filter(
      (e) => e && (e.method === 'totp' || e.method === 'mfa') && typeof e.timestamp === 'number',
    )
    .map((e) => e!.timestamp as number);
  if (ts.length === 0) return null;
  return nowSec - Math.max(...ts);
}

/**
 * Whether the session's MFA step-up is FRESH (asserted within
 * STEP_UP_MAX_AGE_SECONDS). Fail-closed: no verified claims, or an unknown or
 * stale age, returns false, so the caller must re-authenticate. This is what
 * makes the dangerous-action gate a *fresh* step-up rather than "the session
 * reached AAL2 at some point".
 */
function stepUpIsFresh(claims: VerifiedSessionClaims | null): boolean {
  if (!claims) return false;
  const age = mfaAssertionAgeFromAmr(claims.amr, Math.floor(Date.now() / 1000));
  return age !== null && age <= STEP_UP_MAX_AGE_SECONDS;
}

/**
 * Hard gate for every `/platform` page and god-mode read. Requires:
 *   1. a signed-in session,
 *   2. the VERIFIED auth email on the platform-admin allowlist,
 *   3. the current session at AAL2 (MFA satisfied).
 *
 * Any failure → 404 (NOT 403): the console's very existence is never
 * revealed to anyone who isn't a verified platform admin. Returns the
 * session for convenience.
 */
export async function requirePlatformAdmin(): Promise<ServerSession> {
  const session = await requireSession();
  const admin = await verifiedPlatformAdmin();
  if (!admin) notFound();
  if ((await currentVerifiedClaims(admin.id))?.aal !== 'aal2') notFound();
  if (!(await holdsNoRecordedBridge(admin))) notFound();
  return session;
}

/**
 * Result of the lighter, throwing check used by SERVER ACTIONS (where a
 * 404 isn't appropriate — actions return ActionResult). Callers map the
 * reason to a clean error.
 */
export type PlatformAdminCheck =
  | {
      ok: true;
      session: ServerSession;
      /**
       * The email Auth verified for this request (auth.getUser()), the one the
       * allowlist passed. `session.email` is the profile column, which the
       * account itself can edit: an audit row's actor takes this one.
       */
      verifiedEmail: string;
      /**
       * The id Auth verified for this request, from the same answer as
       * verifiedEmail. `session.userId` comes from the request's session read;
       * a caller that records the actor's id and email as one pair takes this
       * one (and may refuse when the two differ).
       */
      verifiedUserId: string;
      /**
       * With requireStepUp only: when the fresh second factor was asserted
       * (ISO, from the same verified claims). A database function that checks
       * a step-up's age itself (automatic response's setter) takes this.
       */
      stepUpAt?: string;
    }
  | { ok: false; reason: 'forbidden' | 'aal2_required' };

/**
 * Action-layer equivalent of requirePlatformAdmin. Use at the top of every
 * platform-admin server action. `requireStepUp` adds the fresh-AAL2
 * requirement for the dangerous actions (act-as, billing changes,
 * provisioning). Without it, an allowlisted account that has an authenticator
 * is still refused (`aal2_required`) until its session has entered the code.
 */
export async function checkPlatformAdmin(
  opts: { requireStepUp?: boolean } = {},
): Promise<PlatformAdminCheck> {
  const session = await requireSession();
  const admin = await verifiedPlatformAdmin();
  if (!admin) return { ok: false, reason: 'forbidden' };
  let stepUpAt: string | undefined;
  if (opts.requireStepUp) {
    // Dangerous actions need a FRESH step-up: AAL2 must be present AND the MFA
    // assertion recent (not just "reached AAL2 at login hours ago"). A stale
    // step-up returns aal2_required; re-authenticating refreshes it. Both are
    // read from ONE verified set of claims, the allowlisted account's own.
    const claims = await currentVerifiedClaims(admin.id);
    if (claims?.aal !== 'aal2') return { ok: false, reason: 'aal2_required' };
    if (!stepUpIsFresh(claims)) return { ok: false, reason: 'aal2_required' };
    const nowSec = Math.floor(Date.now() / 1000);
    const age = mfaAssertionAgeFromAmr(claims.amr, nowSec);
    if (age !== null) stepUpAt = new Date((nowSec - age) * 1000).toISOString();
  } else if (await owesStepUp(admin)) {
    return { ok: false, reason: 'aal2_required' };
  }
  if (!(await holdsNoRecordedBridge(admin))) return { ok: false, reason: 'forbidden' };
  // isPlatformAdmin passed on this email, so it is a non-empty string.
  return {
    ok: true,
    session,
    verifiedEmail: admin.email ?? '',
    verifiedUserId: admin.id,
    ...(stepUpAt !== undefined ? { stepUpAt } : {}),
  };
}

/** The one answer checkPlatformConsoleRead() gives every caller it turns away. */
export const PLATFORM_CONSOLE_READ_REFUSED = Object.freeze({ ok: false } as const);

export type PlatformConsoleReadCheck = { ok: true } | typeof PLATFORM_CONSOLE_READ_REFUSED;

/**
 * THE CONSOLE'S OWN RULE, FOR A READ THE CONSOLE POLLS. Exactly what
 * requirePlatformAdmin() asks of a page, for a Server Action that hands
 * console data to a page that is already open:
 *   1. a signed-in session,
 *   2. the VERIFIED auth email on the platform-admin allowlist (and no factor
 *      that carries the passkey bridge's name),
 *   3. the session at AAL2 OUTRIGHT, read from verified claims of that same
 *      account,
 *   4. no recorded passkey bridge.
 *
 * NOT checkPlatformAdmin(): without its fresh step-up that check lets an
 * allowlisted account that has no authenticator through on its password
 * alone (owesStepUp owes nothing there), which the console itself never
 * does. A read behind that check would be a door to console data weaker
 * than the console.
 *
 * ONE ANSWER FOR EVERY FAILURE: the same frozen value whether there is no
 * session, the email is not on the list, the session has no second step, a
 * bridge is recorded, or anything could not be read (it never throws and
 * never redirects: a poll must not move the page). A caller cannot tell which
 * it was, and neither can whoever sent the request.
 */
export async function checkPlatformConsoleRead(): Promise<PlatformConsoleReadCheck> {
  try {
    if (!(await getServerSession())) return PLATFORM_CONSOLE_READ_REFUSED;
    const admin = await verifiedPlatformAdmin();
    if (!admin) return PLATFORM_CONSOLE_READ_REFUSED;
    if ((await currentVerifiedClaims(admin.id))?.aal !== 'aal2') {
      return PLATFORM_CONSOLE_READ_REFUSED;
    }
    if (!(await holdsNoRecordedBridge(admin))) return PLATFORM_CONSOLE_READ_REFUSED;
    return { ok: true };
  } catch {
    // A redirect the session load raises (a disabled account), or a read that
    // failed: refused like everything else.
    return PLATFORM_CONSOLE_READ_REFUSED;
  }
}

/** The one answer checkPlatformAdminInRouteHandler() gives every caller it turns away. */
export const PLATFORM_ROUTE_ADMIN_REFUSED = Object.freeze({ ok: false } as const);

export type PlatformRouteAdminCheck =
  | {
      ok: true;
      /**
       * The id Auth verified from this request's own cookie session. A route
       * compares it with the id its own getUser() read, and acts as it.
       */
      verifiedUserId: string;
    }
  | typeof PLATFORM_ROUTE_ADMIN_REFUSED;

/**
 * THE CONSOLE'S ONE-TAP RULE, FOR A ROUTE HANDLER (a cookie route under
 * /api, such as automatic response's all-off route). What the console asks of
 * a press that needs no fresh code (checkPlatformConsoleRead's rule), read
 * ONLY from the request's own cookie session:
 *   1. the VERIFIED auth user (auth.getUser() on the cookie client), its email
 *      on the allowlist, and no factor that carries the passkey bridge's name;
 *   2. that same account's verified claims at aal2 OUTRIGHT (so it owes no
 *      code, and an account with no authenticator is refused);
 *   3. the account not disabled, read as the cookie routes read it
 *      (loadAccountStatus on the cookie client; an unreadable status is
 *      refused);
 *   4. no recorded passkey bridge (asked last, as every gate here does).
 * It returns the verified id, which the caller compares with its own.
 *
 * WHY NOT getServerSession(), requireSession() OR checkPlatformAdmin(). They
 * start from the identity header the proxy sets, and the proxy does not run
 * on /api (src/proxy.ts's matcher; session.ts says so): there the header is
 * absent, so they find no session and refuse every admin, or it is whatever
 * the client sent. This reads no request header at all. A route never takes
 * an id or an email the page sends.
 *
 * ONE ANSWER FOR EVERY FAILURE, never a throw and never a redirect, like
 * checkPlatformConsoleRead().
 */
export async function checkPlatformAdminInRouteHandler(): Promise<PlatformRouteAdminCheck> {
  try {
    const admin = await verifiedPlatformAdmin();
    if (!admin) return PLATFORM_ROUTE_ADMIN_REFUSED;
    if ((await currentVerifiedClaims(admin.id))?.aal !== 'aal2') {
      return PLATFORM_ROUTE_ADMIN_REFUSED;
    }
    if ((await loadAccountStatus(await createClient(), admin.id)) !== 'active') {
      return PLATFORM_ROUTE_ADMIN_REFUSED;
    }
    if (!(await holdsNoRecordedBridge(admin))) return PLATFORM_ROUTE_ADMIN_REFUSED;
    return { ok: true, verifiedUserId: admin.id };
  } catch {
    return PLATFORM_ROUTE_ADMIN_REFUSED;
  }
}
