import 'server-only';

import { parseCookieHeader } from '@supabase/ssr';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { accessTokenFromAuthCookie, authCookieKey } from '@/lib/supabase/auth-cookie';
import { createClient } from '@/lib/supabase/server';
import { guardedServerSupabaseFetch } from '@/lib/supabase/url-length-guard.server';
import { loadEffectivePermissions } from '@/lib/auth/effective-permissions';
import { effectiveModules, NON_CORE_MODULE_IDS } from '@/lib/modules/effective-modules';
import { moduleSetFromReads } from '@/lib/modules/module-state';
import { accountIsDisabledOrThrow, loadAccountStatus } from '@/lib/auth/account-status';
import {
  authCheckDidNotAnswer,
  forgetApiRefusal,
  noteApiRefusal,
  tokenMayStillBeCurrent,
} from '@/lib/auth/api-refusal';
import { bearerTokenFrom, refusesCrossSiteCookieWrite } from '@/lib/auth/cross-site-request';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { readVerifiedSessionClaimsOf } from '@/lib/auth/verified-claims';
import {
  PAGE_ORGANIZATION_HEADER,
  PAGE_ORGANIZATION_PARAM,
  PAGE_ORGANIZATION_REFUSED_LOG,
  pageOrganizationDiffers,
} from '@/lib/page-organization/header';
import type { ServiceContext } from '@/server/services/context';

import {
  holdMembership,
  parseRequestContextBundle,
  type BundleMembership,
} from '@/lib/auth/request-context-bundle';

import type { Role, Database, ModuleId, Permission } from '@stockpilot/core';
import {
  authenticatorSetUpOwed,
  effectivePermissions,
  policyRequiresAuthenticator,
  stepUpOwed,
  unwrapOrganizationEmbed,
} from '@stockpilot/core';

import {
  enforcedMfaPolicy,
  markMfaPolicyUnread,
  mfaPolicyWasUnread,
  readOrganizationMfaPolicy,
  UNREADABLE_ORG_MFA_POLICY,
  type MfaPolicy,
} from '@/lib/auth/mfa-policy';

/**
 * The context, marked when the organization's authenticator policy behind it
 * was not read (lib/auth/mfa-policy.ts markMfaPolicyUnread). The same object,
 * with the same fields and values, either way.
 */
function withPolicyMark<T extends object>(ctx: T, policyUnread: boolean): T {
  return policyUnread ? markMfaPolicyUnread(ctx) : ctx;
}

/** Why an organization's authenticator policy was not read. */
type PolicyUnreadCause = 'hidden_row' | 'not_a_policy' | 'read_failed';

/**
 * At most one report per cause per this many milliseconds per server
 * instance. Every request in the state still writes its console line; the
 * report tells an operator the state exists (a phone sends a refused write
 * again at every sync, so the requests repeat for as long as it lasts).
 */
const POLICY_UNREAD_REPORT_INTERVAL_MS = 10 * 60_000;
const policyUnreadReportedAt = new Map<PolicyUnreadCause, number>();

/** Test hook: forget when each cause was last reported. */
export function resetPolicyUnreadReportsForTests(): void {
  policyUnreadReportedAt.clear();
}

/**
 * One warning report for the cause, unless one went out from this instance
 * within the interval. It carries the cause code only: no organization, user,
 * row value or address.
 */
function reportPolicyUnread(cause: PolicyUnreadCause): void {
  const now = Date.now();
  const last = policyUnreadReportedAt.get(cause);
  const since = last === undefined ? null : now - last;
  if (since !== null && since >= 0 && since < POLICY_UNREAD_REPORT_INTERVAL_MS) return;
  policyUnreadReportedAt.set(cause, now);
  void reportError(
    new Error(
      "An organization's authenticator policy could not be read; the request was held to the strictest policy",
    ),
    { tag: 'auth.mfa_policy.unread', level: 'warning', extra: { cause } },
  );
}

/**
 * Whether the organization row (or embed) that came back carries no policy
 * this app knows: hidden from this member, or a value that is not a policy.
 * When it does not, one log line with a fixed message and a cause code,
 * never a value, id or address from the row, and the cause's report
 * (reportPolicyUnread). A read that errors logs in its own catch instead.
 */
function policyNotReadFrom(org: Parameters<typeof readOrganizationMfaPolicy>[0]): boolean {
  if (readOrganizationMfaPolicy(org) !== null) return false;
  const cause = unwrapOrganizationEmbed(org) === null ? 'hidden_row' : 'not_a_policy';
  console.warn('[api-context] authenticator policy not read:', cause);
  reportPolicyUnread(cause);
  return true;
}

/**
 * Mirror of resolveMfaState() in context.ts but parameterized over an
 * arbitrary Supabase client (cookie-bound or bearer-bound). Both auth
 * paths in withApiContext need the same MFA gate the cookie path
 * gets via withContext().
 */
/**
 * Reads the `aal` claim from a Supabase JWT WITHOUT verifying the signature —
 * the caller MUST have already validated the token (we only call this after
 * `auth.getUser(bearer)` succeeds). Used for the bearer/API path because the
 * bearer-bound client has no stored session, so
 * `auth.mfa.getAuthenticatorAssuranceLevel()` (which reads getSession()) would
 * return currentLevel=null and wrongly report a real AAL2 token as unsatisfied.
 * The token's own `aal` claim is the authoritative AAL of that session.
 */
export function aalFromJwt(token: string): 'aal1' | 'aal2' | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as {
      aal?: unknown;
    };
    return payload.aal === 'aal2' ? 'aal2' : payload.aal === 'aal1' ? 'aal1' : null;
  } catch {
    return null;
  }
}

/** A session's assurance level; null when it cannot be read, which counts as not aal2. */
type SessionAal = 'aal1' | 'aal2' | null;

/**
 * The level of the session the request came with, read only when a rule needs
 * it: the bearer token's own claim (aalFromJwt), or on the cookie path the
 * level of the validated user's own session (cookieSessionLevel).
 */
type SessionLevelReader = () => Promise<SessionAal>;

/** A GoTrue user's factors, as getUser() returns them; only `status` is read. */
type UserFactors = Array<{ status?: string }> | null | undefined;

async function resolveApiMfaState(
  supabase: any,
  organizationId: string,
  role: Role,
  // The (already validated) user's factors — read off the GoTrue user
  // object both paths have in hand, so it costs no extra auth round-trip.
  // A verified one escalates: an enrolled factor must be satisfied
  // regardless of org policy, and it decides the gate's error shape
  // ('aal2_required' vs 'mfa_required').
  factors: UserFactors,
  // The session's level, read only when MFA is required. Couldn't read
  // (null, or a throw) → fail closed.
  level: SessionLevelReader,
): Promise<{ mfaRequired: boolean; mfaSatisfied: boolean; mfaEnrolled: boolean }> {
  // The factor list is read first: a list that cannot be read throws here,
  // before the organization's policy is read.
  userHasVerifiedFactor({ factors });
  let policy: MfaPolicy;
  // Not read: the read failed, or the row came back hidden or with no policy
  // it knows. The labels below are then marked (withPolicyMark).
  let policyUnread = false;
  try {
    const { data: org, error } = await supabase
      .from('organizations')
      .select('mfa_policy')
      .eq('id', organizationId)
      .maybeSingle();
    // THE ERROR IS NOT A THROW. postgrest-js resolves a failed request as
    // `{ data: null, error }` unless throwOnError is set, and it is not set
    // anywhere in this app — so a statement timeout, a gateway 5xx or a lock on
    // `organizations` used to land on `?? 'optional'` and turn the MFA gate
    // OFF for anyone not already enrolled. Since 0167 the stored default is
    // 'admins_required', so that fallback was more permissive than any real
    // organization's policy.
    //
    // An unreadable policy never yields a lesser policy: the error is thrown
    // here and the catch below holds the session to the strictest policy, as
    // the page path does for a failed organization read (resolveMfaState in
    // services/context.ts).
    //
    // Zero rows is not an error: `maybeSingle()` reports it as
    // `{ data: null, error: null }`. It means row level security hid the row
    // from this member, and since 2026-09-22 that is held to the STRICTEST
    // policy instead of 'optional' (lib/auth/mfa-policy.ts).
    if (error) throw new Error(`mfa_policy unreadable: ${error.code || 'unknown'}`);
    policy = enforcedMfaPolicy(org);
    policyUnread = policyNotReadFrom(org);
  } catch (err) {
    // Fail CLOSED: a read that errors is held to the STRICTEST policy, exactly
    // like a hidden row, never to a lesser one. A flaky org lookup must NOT
    // let an admin bypass MFA on the bearer/API path.
    //
    // The strictest policy, not "unsatisfied whatever the session": that would
    // be stricter than any policy an organization can have, and would answer
    // a session at aal2, which every policy lets through, "Re-authenticate
    // with MFA" when no code can help. all_required lets through only a
    // session at aal2, and every other policy lets that session through too,
    // so nothing passes here that the unread policy would refuse. Mirrors
    // resolveMfaState() in services/context.ts.
    console.error('[resolveApiMfaState] failed:', err);
    reportPolicyUnread('read_failed');
    policy = UNREADABLE_ORG_MFA_POLICY;
    policyUnread = true;
  }
  return withPolicyMark(await mfaFromPolicy(policy, role, factors, level), policyUnread);
}

/**
 * The MFA decision once the org's policy is known. Split out of
 * resolveApiMfaState so the one-round-trip path below can hand the policy
 * straight over: it already came back with the membership.
 */
async function mfaFromPolicy(
  policy: MfaPolicy,
  role: Role,
  factors: UserFactors,
  level: SessionLevelReader,
): Promise<{ mfaRequired: boolean; mfaSatisfied: boolean; mfaEnrolled: boolean }> {
  const hasVerifiedFactor = userHasVerifiedFactor({ factors });
  let mfaRequired = false;
  let mfaSatisfied = false;
  try {
    // The one rule (@stockpilot/core): everyone under all_required, owners
    // and admins under admins_required.
    const policyRequired = policyRequiresAuthenticator(policy, role);
    // ENROLLMENT ESCALATES (HI-6): mirrors resolveMfaState() in
    // services/context.ts — a verified factor must be satisfied even under
    // an 'optional' policy, or a stolen password alone reaches the API at
    // AAL1 untouched.
    mfaRequired = policyRequired || hasVerifiedFactor;
    // A policy that requires an authenticator is met only by an account that
    // has one (the core rule, authenticatorSetUpOwed): the same answer
    // resolveMfaState() in services/context.ts gives pages and Server Actions
    // ('mfa_required', set one up first), with no level read.
    if (authenticatorSetUpOwed(policy, role, factors)) {
      return { mfaRequired: true, mfaSatisfied: false, mfaEnrolled: false };
    }
    if (mfaRequired) {
      // The bearer token's own claim, or the validated cookie user's own
      // level: never a level read from a session the request cannot tie to
      // the user it validated (docket S43a, review round 1).
      mfaSatisfied = (await level()) === 'aal2';
    } else {
      mfaSatisfied = true;
    }
  } catch (err) {
    // Fail CLOSED — the session's level could not be read, so MFA is
    // required and unsatisfied. The policy is already known here; this
    // catch covers the level read only.
    console.error('[resolveApiMfaState] failed:', err);
    return { mfaRequired: true, mfaSatisfied: false, mfaEnrolled: hasVerifiedFactor };
  }
  return { mfaRequired, mfaSatisfied, mfaEnrolled: hasVerifiedFactor };
}

/**
 * The whole request context in ONE round trip, for both API paths.
 *
 * WHY. `/api/**` is deliberately outside the proxy matcher (src/proxy.ts: "API
 * routes always handle their own auth"), so the verified-identity header the
 * page path keys its bundle on is never set here and
 * `loadRequestContextBundle()` returns null. The API builder therefore kept
 * doing what the page path stopped doing in migration 0355: seven to nine
 * separate reads, in serial waves, on every call.
 *
 * Measured locally on a dashboard load, `/api/v1/me/releases` cost 11 Supabase
 * calls in total. NINE of them are this builder: one `auth/v1/user`, two
 * `user_profiles` (the membership choice and the account-status check), one
 * `organization_members`, two `organizations` (the MFA policy and the comp
 * flag), one `organization_modules`, and the two permission-override tables —
 * ten when a user with no default organization needs the extra membership
 * query. The other two are the route's own reads.
 *
 * This asks `get_request_context()` (0355) with the caller's OWN client, so the
 * same row level security decides the answer on both paths, and the strict
 * parser refuses anything it does not recognise.
 *
 * WHAT IT IS NOT. Not a cache: evaluated per request, so a revoked permission
 * or a disabled account bites on the next call exactly as before. Not a policy:
 * every gate below (membership, account status, MFA, modules, permissions) is
 * the same rule applied to the same rows from a different source.
 *
 * `null` means "resolve this request the old way", and the legacy reads keep
 * every fail-closed rule they have. That covers a deploy ahead of its
 * migration, a failed or unrecognised answer, a profile row the caller cannot
 * read (whose "unreadable" status must stay a 5xx, not a silent "active"), and
 * an organization row hidden by row level security (whose MFA policy and comp
 * flag must never be guessed). The same holds for the permission overrides:
 * when the legacy loader cannot read a non-owner's, it throws
 * PermissionsUnavailableError, a 5xx, never the role's defaults and never the
 * `null` every route answers as 401 (docket S19).
 *
 * Neither path writes the request's work: this module and everything it loads
 * only read (lib/auth/api-context.read-only.guard.test.ts). That is what lets
 * apiContextGate (server/lib/api-context-gate.ts) answer those throws, and the
 * membership choice's MembershipUnavailableError, as a 503 marked as refused
 * before any write, which the phone may send again (docket S26). A write added
 * here would make it send a change twice.
 */
type ApiBundleResolution =
  /** Use the legacy reads. */
  | null
  /**
   * The bundle answered, and the answer is "no": 401, exactly as the legacy
   * path would. `disabled` when the no is the account's disable flag;
   * `noMembership` when the account is active and the membership asked for
   * (named, default or oldest) was not among its accepted ones
   * (noteNoMembership).
   */
  | { ok: false; disabled?: true; noMembership?: true }
  | {
      ok: true;
      organizationId: string;
      role: Role;
      mfaPolicy: MfaPolicy;
      enabledModules: Set<ModuleId>;
      permissions: Set<Permission>;
      /** The membership that answered, attached to the context it produces
       *  (holdMembership): a catalog load reads the organization's
       *  ordering-visibility hide mark from it with no round trip (0413). */
      held: BundleMembership;
    };

async function resolveApiContextFromBundle(
  supabase: any,
  userId: string,
  requestedOrgId: string | null,
): Promise<ApiBundleResolution> {
  if (process.env.REQUEST_CONTEXT_RPC === 'off') return null;
  try {
    // GET: PostgREST runs a STABLE function in a read-only transaction.
    const { data, error } = await supabase.rpc('get_request_context', undefined, { get: true });
    if (error) {
      // Codes only: never the message, which can quote request details.
      console.warn('[api-context] rpc failed, using the legacy reads:', error.code || 'unknown');
      return null;
    }
    const bundle = parseRequestContextBundle(data, userId);
    if (!bundle) {
      // NOT a legitimate answer: a shape this code does not understand, which
      // is permanent for this caller and now costs the RPC ON TOP OF the full
      // legacy reads. Logged for the same reason the page path logs it — a
      // fast path that is permanently dead must not be invisible.
      console.warn('[api-context] unexpected answer, using the legacy reads');
      return null;
    }
    // A profile the caller cannot read is NOT "active": the legacy path turns
    // that into a 5xx through accountIsDisabledOrThrow, and it must keep doing
    // so. That IS a legitimate answer, so it stays quiet.
    if (!bundle.profile) return null;
    if (bundle.profile.disabled_at !== null) return { ok: false, disabled: true };

    // The same three-step choice pickActiveMembership makes, against the same
    // accepted-memberships-only set, already ordered oldest first by 0355.
    // Postgres compared `X-Organization-Id` as a uuid, which ignores case; a
    // JS `===` does not, and iOS hands out UPPERCASE uuid strings by default.
    // Matching case-sensitively here would 401 a caller the legacy path served.
    const wanted = requestedOrgId?.toLowerCase() ?? null;
    const held = wanted
      ? (bundle.memberships.find((m) => m.organization_id.toLowerCase() === wanted) ?? null)
      : (bundle.memberships.find(
          (m) => m.organization_id === bundle.profile?.default_organization_id,
        ) ??
        bundle.memberships[0] ??
        null);
    // A requested organization the caller is not an accepted member of is a
    // refusal, not a fallback — the legacy path returns null for it too.
    if (!held) return { ok: false, noMembership: true };
    // No organization row means row level security hid it from a member, which
    // should not happen. Hand it to the legacy reads rather than invent a comp
    // flag here. They hold the session to the STRICTEST MFA policy, not
    // 'optional', so this fallback is no more permissive than this path.
    if (!held.organization) return null;

    return {
      ok: true,
      organizationId: held.organization_id,
      role: held.role,
      mfaPolicy: enforcedMfaPolicy(held.organization),
      enabledModules: effectiveModules(
        held.enabled_modules.map((module_id) => ({ module_id })),
        held.organization.all_modules_comp,
      ),
      // The SAME bundle the role came from, so a role and the overrides that
      // modify it can never be read from two different moments. Owner is never
      // overridable except for a platform-managed key StockPilot denied them
      // (core effectivePermissions applies only that), exactly as
      // resolvePermissions() has it on the page path.
      permissions: effectivePermissions(held.role, held.role_overrides, held.user_overrides),
      held,
    };
  } catch {
    // A fixed string, never the error: it can quote request details.
    console.warn('[api-context] bundle call threw, using the legacy reads');
    return null;
  }
}

/**
 * True when a GoTrue user object carries at least one VERIFIED factor.
 * `getUser()` returns the user's factors inline, so this costs nothing
 * beyond the validation call both withApiContext paths already make.
 * A missing `factors` array reads as unenrolled — identical to the
 * pre-HI-6 behavior for that user, never wider.
 */
function userHasVerifiedFactor(user: { factors?: UserFactors }): boolean {
  return (user.factors ?? []).some((f) => f.status === 'verified');
}

/**
 * The assurance level of a COOKIE session, as the session of `userId`, the
 * user getUser() just validated on this client: the `aal` of the access token
 * the session holds once its signature checks out, and only when that token's
 * subject is `userId` (readVerifiedSessionClaimsOf). Anything else is null,
 * which every rule here counts as not aal2.
 *
 * WHY NOT getAuthenticatorAssuranceLevel() (docket S43a, review round 1). It
 * LOADS the stored session again and decodes whatever that load returns, and a
 * load refreshes the session, with the cookie's own refresh token, whenever the
 * cookie's own `expires_at` says it is within 90 s of expiry (auth-js
 * __loadSession). Whoever sends the cookie writes both fields: an enrolled
 * member's aal1 access token (the password alone gives it), which getUser()
 * validates, beside the refresh token of ANOTHER account's aal2 session, timed
 * to pass the margin while GoTrue answers /user. The level then came from the
 * other account's session, so the refusal below passed and the context was
 * labelled satisfied. A refresh of the member's own session keeps its subject,
 * so it still answers.
 */
async function cookieSessionLevel(supabase: any, userId: string): Promise<SessionAal> {
  try {
    return (await readVerifiedSessionClaimsOf(supabase, userId))?.aal ?? null;
  } catch {
    // Unreadable: null, which the rules count as not aal2.
    return null;
  }
}

/**
 * core's stepUpOwed() over `factors`, with the level read only when it can
 * matter: the rule owes nothing to an account with no verified factor at any
 * level, so a caller who never enrolled pays no read.
 */
async function owesStepUp(
  factors: Array<{ status?: string }> | null | undefined,
  level: SessionLevelReader,
): Promise<boolean> {
  // Owed at no level at all means never owed: no verified factor, no read.
  if (!stepUpOwed(factors, null)) return false;
  return stepUpOwed(factors, await level());
}

/**
 * Whether a COOKIE session still owes its authenticator code (docket S43a):
 * core's stepUpOwed() over the user getUser() just returned and the level of
 * THAT user's own session (cookieSessionLevel). An error, a throw, a missing
 * level, or a session that now holds another account counts as not aal2
 * (fail closed).
 *
 * Exported for the routes that build their own principal from the cookie
 * session instead of calling withApiContext (the QuickBooks and Sage Intacct
 * OAuth callbacks), so they ask the same question the same way
 * (src/test/api-step-up.guard.test.ts holds them to it). Call it with the user
 * getUser() returned on the same client.
 */
export async function cookieSessionOwesStepUp(
  supabase: any,
  user: { id: string; factors?: Array<{ status?: string }> | null },
): Promise<boolean> {
  return owesStepUp(user.factors, () => cookieSessionLevel(supabase, user.id));
}

/** The authenticator state a ServiceContext carries (mfaRequired, mfaSatisfied, mfaEnrolled). */
export type SessionMfaState = Awaited<ReturnType<typeof resolveApiMfaState>>;

/**
 * The authenticator state of a COOKIE session in one organization, for the
 * routes that build their own principal instead of calling withApiContext (the
 * QuickBooks and Sage Intacct OAuth callbacks). The same decision
 * withApiContext makes on its cookie path (resolveApiMfaState, the
 * organization's policy through enforcedMfaPolicy, an unreadable or hidden
 * policy held to the strictest one) and the one pages and Server Actions get
 * from resolveMfaState in services/context.ts
 * (api-context.page-parity.test.ts pins all three to one answer).
 *
 * A route refuses when `mfaRequired && !mfaSatisfied`, as assertPermission
 * does, and hands the three values to any context it builds (the one it passes
 * to audit() included), so that context describes the session as it was.
 * src/test/api-step-up.guard.test.ts holds the listed routes to both. Call it
 * with the user getUser() returned on the same client and the member's role in
 * `organizationId`.
 */
export async function cookieSessionMfaState(
  supabase: any,
  user: { id: string; factors?: Array<{ status?: string }> | null },
  organizationId: string,
  role: Role,
): Promise<SessionMfaState> {
  return resolveApiMfaState(supabase, organizationId, role, user.factors, () =>
    cookieSessionLevel(supabase, user.id),
  );
}

/**
 * Mirror of the enabled-module query in withContext() (services/context.ts),
 * parameterized over an arbitrary Supabase client so both the cookie and
 * bearer API paths populate ctx.enabledModules and assertModuleEnabled()
 * works inside API route handlers. Core modules are always treated as
 * enabled by assertModuleEnabled even if absent from this set.
 *
 * One difference from withContext(), on purpose (docket S81): when a read
 * fails, the module state that read would have decided is unknown here, not
 * off (lib/modules/module-state.ts), so a phone is never told a module is off
 * because a read failed.
 */
async function resolveApiEnabledModules(
  supabase: any,
  organizationId: string,
): Promise<Set<ModuleId>> {
  // Rows AND the comp flag, exactly as the dashboard resolves them. This read
  // the rows alone until 2026-09, so a comped organization with no explicit
  // rows had every module on the web and none through /api/v1: module-gated
  // routes refused it, and the mobile snapshot hid its navigation.
  const [mods, org] = await Promise.all([
    supabase
      .from('organization_modules')
      .select('module_id')
      .eq('organization_id', organizationId)
      .eq('enabled', true),
    supabase
      .from('organizations')
      .select('all_modules_comp')
      .eq('id', organizationId)
      .maybeSingle(),
  ]);
  // A failed read is NOT "off" (docket S81). supabase-js resolves it as
  // `{ data: null, error }`, and a set built from that alone would be the set
  // of an organization that switched every module off. So what the reads that
  // worked say is on stays on (an unreadable flag still grants nothing); any
  // other module's state is unknown, and asking about it, or listing the set,
  // throws ModulesUnavailableError (lib/modules/module-state.ts), which the
  // phone retries. Codes only: the message can quote request details.
  //
  // Only a list of rows that each name a module is an answer. postgrest-js
  // resolves an empty body with no error and data null (a 2xx as it came, a
  // 404 rewritten to 204), the same shape effective-permissions.ts refuses
  // for the overrides, so that counts as a failed read too.
  const rowsUnread =
    Boolean(mods.error) ||
    !Array.isArray(mods.data) ||
    (mods.data as unknown[]).some(
      (r) =>
        !r || typeof r !== 'object' || typeof (r as { module_id?: unknown }).module_id !== 'string',
    );
  if (mods.error) {
    console.error('[resolveApiEnabledModules] rows unreadable:', mods.error.code || 'unknown');
  } else if (rowsUnread) {
    console.error('[resolveApiEnabledModules] rows unreadable: not a list of module rows');
  }
  // The comp flag is a NOT NULL boolean, so only an organization row that
  // carries a boolean flag is an answer. No row without an error is row
  // level security hiding it from a member, the case the one-round-trip read
  // hands here on purpose (resolveApiContextFromBundle: `if
  // (!held.organization) return null`); the MFA policy read above holds a
  // hidden row to the strictest policy. Either way the flag was never seen,
  // so it counts as a failed read and grants nothing.
  const orgRow = org.data as { all_modules_comp?: unknown } | null;
  const compUnread =
    Boolean(org.error) ||
    !orgRow ||
    typeof orgRow !== 'object' ||
    typeof orgRow.all_modules_comp !== 'boolean';
  if (org.error) {
    console.error('[resolveApiEnabledModules] comp flag unreadable:', org.error.code || 'unknown');
  }
  const comped = compUnread ? false : orgRow!.all_modules_comp === true;
  const known = effectiveModules(
    rowsUnread ? null : (mods.data as Array<{ module_id: string }>),
    comped,
  );
  const readFailed = rowsUnread || compUnread;
  return moduleSetFromReads(known, readFailed, NON_CORE_MODULE_IDS);
}

type ActiveMembership = { organization_id: string; role: Role };

/** The reads pickActiveMembership makes, named in its log line. */
type MembershipRead =
  | 'membership_named'
  | 'profile_default'
  | 'membership_default'
  | 'membership_oldest'
  | 'membership_any';

/**
 * The text Postgres reads as the uuid in `X-Organization-Id`, in the spelling
 * the one-round-trip read compares (lowercased, so any case). Any other text
 * names no organization of anyone's.
 */
const ORGANIZATION_ID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One line naming the read and its code (never the message), then the refusal. */
function membershipUnread(read: MembershipRead, code: string): never {
  console.error('[pickActiveMembership] read did not answer, request refused:', read, code);
  throw new MembershipUnavailableError();
}

type ListRead = { data: unknown; error: { code?: string } | null; status?: number };

/**
 * Runs one LIST read (at most one row: the reads below filter by a key or
 * `.limit(1)`) and keeps only an answer: its row, or null when the list is
 * empty. Only a list answered with status 200 is an answer. supabase-js
 * RESOLVES a failed read as `{ data: null, error }`, and postgrest-js resolves
 * four gateway answers with no error and data null (a 404 with an empty body,
 * rewritten to 204; a 2xx with an empty body or the body `null`; a non-2xx
 * whose body is JSON `null`). None is a list, so each refuses, the same rule
 * the module rows above follow. A single-row read (`maybeSingle`) would turn
 * an empty list into the same null, which is why these read a list.
 */
async function answerOf(
  read: MembershipRead,
  query: () => PromiseLike<ListRead>,
): Promise<unknown> {
  let res: ListRead;
  try {
    res = await query();
  } catch {
    return membershipUnread(read, 'threw');
  }
  if (res.error) return membershipUnread(read, res.error.code || 'unknown');
  if (res.status !== 200 || !Array.isArray(res.data)) {
    return membershipUnread(read, `no list (status ${res.status ?? 'none'})`);
  }
  if (res.data.length > 1) return membershipUnread(read, 'more than one row');
  return res.data[0] ?? null;
}

/**
 * A membership read's answer: no row (null), or a row naming an organization
 * and a role. A row without them was not an answer about this person's
 * membership, so it refuses as a failed read does.
 */
function membershipFrom(read: MembershipRead, data: unknown): ActiveMembership | null {
  if (data === null) return null;
  const row = data as { organization_id?: unknown; role?: unknown };
  if (
    typeof row !== 'object' ||
    Array.isArray(row) ||
    typeof row.organization_id !== 'string' ||
    typeof row.role !== 'string'
  ) {
    return membershipUnread(read, 'unexpected');
  }
  return { organization_id: row.organization_id, role: row.role as Role };
}

/**
 * Resolves the active membership for an API request (both sign-in paths).
 *
 *   1. If the request carries `X-Organization-Id`, use that — but only
 *      after verifying the user actually belongs to it. A bad header
 *      returns null (caller 401s) rather than silently falling back,
 *      so a mobile client can't end up scoped to the wrong org if its
 *      requested org was deleted/revoked.
 *   2. Otherwise honor `user_profiles.default_organization_id` (parity
 *      with the cookie path's loadSessionAndContext).
 *   3. Last resort: the oldest accepted membership.
 *
 * Only an ANSWER moves the choice along (docket S90). "No row" is one: no
 * membership in the named organization, or none at all, is null; no profile
 * row, no default, or a default the person is no longer a member of goes on
 * to step 3. A read that did not answer (an error, a thrown call, an answer
 * that is not a list at status 200, a row without the columns asked for)
 * throws MembershipUnavailableError: a retryable 5xx, never the null every
 * route answers as 401. The choice moves
 * to step 3 only on an answer, so a request is served in the oldest
 * membership only when the reads said there is no usable default.
 */
async function pickActiveMembership(
  supabase: any,
  userId: string,
  requestedOrgId: string | null,
): Promise<ActiveMembership | null> {
  if (requestedOrgId) {
    // Not an organization id: no membership, as the one-round-trip read
    // answers it. Not sent to Postgres, whose answer to it is an error (22P02),
    // which a phone with a damaged saved workspace would retry for ever.
    if (!ORGANIZATION_ID_TEXT.test(requestedOrgId)) return null;
    return membershipFrom(
      'membership_named',
      await answerOf('membership_named', () =>
        supabase
          .from('organization_members')
          .select('organization_id, role')
          .eq('user_id', userId)
          .eq('organization_id', requestedOrgId)
          .not('accepted_at', 'is', null)
          .limit(1),
      ),
    );
  }

  const profile = await answerOf('profile_default', () =>
    supabase.from('user_profiles').select('default_organization_id').eq('id', userId).limit(1),
  );
  // No profile row is an answer: no default. A row is one only when it
  // carries the column asked for, a uuid or null.
  let defaultOrgId: string | null = null;
  if (profile !== null) {
    if (typeof profile !== 'object' || Array.isArray(profile)) {
      membershipUnread('profile_default', 'unexpected');
    }
    const value = (profile as { default_organization_id?: unknown }).default_organization_id;
    if (typeof value === 'string') defaultOrgId = value;
    else if (value !== null) membershipUnread('profile_default', 'unexpected');
  }
  if (defaultOrgId) {
    const member = membershipFrom(
      'membership_default',
      await answerOf('membership_default', () =>
        supabase
          .from('organization_members')
          .select('organization_id, role')
          .eq('user_id', userId)
          .eq('organization_id', defaultOrgId)
          .not('accepted_at', 'is', null)
          .limit(1),
      ),
    );
    if (member) return member;
  }

  return membershipFrom(
    'membership_oldest',
    await answerOf('membership_oldest', () =>
      supabase
        .from('organization_members')
        .select('organization_id, role')
        .eq('user_id', userId)
        .not('accepted_at', 'is', null)
        // Oldest first, like loadSessionAndContext and get_request_context() (0355):
        // the page and the cookie-authed /api calls it makes must agree on the
        // organization of a user who has several and no valid default.
        .order('created_at', { ascending: true })
        .order('organization_id', { ascending: true })
        .limit(1),
    ),
  );
}

/**
 * memberAndStatus's answer for an active account whose membership reads
 * answered "none": withApiContext still answers null for it, as before.
 */
const NO_MEMBERSHIP = Symbol('no-membership');

/**
 * The membership choice and the account status, read in parallel, answered in
 * one order on both API paths. null is the uniform 401 an anonymous caller
 * gets.
 *
 *   1. A disabled account is null, whatever the membership reads answered.
 *      The GoTrue ban normally rejects the request earlier, at getUser(); this
 *      is the backstop for the window where the flag landed but the ban write
 *      did not.
 *   2. An UNREADABLE status throws AccountStatusUnavailableError, and a
 *      membership read that did not answer throws MembershipUnavailableError
 *      (pickActiveMembership). Each still refuses the request (an authz check
 *      that cannot read its input must deny), but as a 5xx the client words as
 *      retryable rather than as the 401 it words as "you do not have access to
 *      that". Through apiContextGate either is the 503 marked as refused
 *      before any write (docket S26), since nothing here writes. When both
 *      reads of the profile row fail, the status refusal is the one thrown.
 *   3. No membership (the reads answered "none") is null.
 *
 * Every null for a disabled account marks the request `account_disabled`
 * (lib/auth/api-refusal.ts): the caller's identity was verified before this
 * runs, so the route may tell that account why. That includes a disabled
 * account whose membership reads answered "none" (the membership policies
 * refuse a disabled account, migration 0310), while an unreadable status
 * there stays the plain null it was.
 */
async function memberAndStatus(
  supabase: any,
  userId: string,
  requestedOrgId: string | null,
  req: Request | undefined,
): Promise<ActiveMembership | typeof NO_MEMBERSHIP | null> {
  const [picked, status] = await Promise.all([
    pickActiveMembership(supabase, userId, requestedOrgId).then(
      (member) => ({ member }),
      (error: unknown) => ({ error }),
    ),
    loadAccountStatus(supabase, userId),
  ]);
  if ('error' in picked) {
    if (accountIsDisabledOrThrow(status)) return refusedAsDisabled(req);
    throw picked.error;
  }
  if (!picked.member) {
    if (status === 'disabled') return refusedAsDisabled(req);
    // An active account with no membership the reads chose: the same null,
    // told apart for accountContextWithoutMembership (B157). An unreadable
    // status stays the plain null it was.
    return status === 'active' ? NO_MEMBERSHIP : null;
  }
  if (accountIsDisabledOrThrow(status)) return refusedAsDisabled(req);
  return picked.member;
}

/** The null of a verified identity whose account is disabled, marked so the route can say so. */
function refusedAsDisabled(req: Request | undefined): null {
  noteApiRefusal(req, 'account_disabled');
  return null;
}

/**
 * What withApiContext had verified about a request it answered null only
 * because the account has no membership it could serve: the user GoTrue
 * validated (past the cross-site rule and the step-up refusal), with an
 * active account status, the client bound to that user, and its factors and
 * session level. Read only by accountContextWithoutMembership (B157).
 */
interface NoMembershipSeen {
  userId: string;
  supabase: ServiceContext['supabase'];
  factors: UserFactors;
  level: SessionLevelReader;
}

/**
 * Per request object (a WeakMap: nothing outlives the request). Each
 * withApiContext call first overwrites its request's entry with null, so a
 * judgment never carries over to a later one of the same request.
 */
const noMembershipSeen = new WeakMap<Request, NoMembershipSeen | null>();

/** The null withApiContext answers when the account has no membership it could serve, noted (B157). */
function noteNoMembership(req: Request | undefined, seen: NoMembershipSeen): null {
  if (req) noMembershipSeen.set(req, seen);
  return null;
}

/**
 * The context of the account-deletion routes (B157): a ServiceContext for a
 * member, exactly as withApiContext builds it, or for an account with no
 * accepted membership at all, the verified user with no organization
 * (accountContextWithoutMembership).
 */
export interface ApiAccountContext {
  organizationId: string | null;
  userId: string;
  supabase: ServiceContext['supabase'];
  mfaRequired: boolean;
  mfaSatisfied: boolean;
  mfaEnrolled?: boolean;
}

/**
 * For the two routes that delete the caller's own account
 * (/api/v1/account/delete and /api/v1/account/delete/code) only, called right
 * after withApiContext answered null for the SAME request: the account's own
 * context when that null was for an account with no accepted membership at
 * all (invited and never accepted, or removed from its last organization), so
 * it can still delete itself from the phone, as the website lets it through
 * /onboarding. That is no parity of confirmation: deleteOwnAccountAction needs
 * no organization context, but it always requires the password or the emailed
 * code from an account with no authenticator (aal2 from one with one). Null for
 * every other null, which the route answers as before (signedOutAnswer reads
 * the request's marks, which this never sets).
 *
 * Everything withApiContext checks before the membership still decided: the
 * token or cookie session was verified, a cookie write from another origin
 * was refused, a session that owes its authenticator code was refused, and a
 * disabled account (or one whose status could not be read) never gets here.
 * Then one read with the user's own client: any accepted membership at all.
 * One found (the request named an organization it is not in, or one joined
 * meanwhile) is null, the 401 it is today. A read that does not answer throws
 * MembershipUnavailableError, as the membership reads above do.
 *
 * The authenticator labels: with no organization, no policy requires an
 * authenticator of the account, so they are what an organization whose policy
 * requires none of the member gives (mfaFromPolicy): a verified authenticator
 * must be satisfied (aal2; a session at aal1 was refused above), and an
 * account with none is not required one. So the delete route answers such an
 * account as it answers such a member: with its password or the emailed code
 * by the web's rule, and with the typed word alone (what the installed
 * phone's Settings sends) by the policy answer, only for a bearer request,
 * still subject to the route's last check of the account's factors before
 * the delete. The route holds a cookie session of such an account to the
 * web's rule (password or code).
 */
export async function accountContextWithoutMembership(
  req: Request,
): Promise<ApiAccountContext | null> {
  const seen = noMembershipSeen.get(req) ?? null;
  if (!seen) return null;
  // One use per judgment.
  noMembershipSeen.set(req, null);
  const any = await answerOf('membership_any', () =>
    (seen.supabase as any)
      .from('organization_members')
      .select('organization_id')
      .eq('user_id', seen.userId)
      .not('accepted_at', 'is', null)
      .limit(1),
  );
  if (any !== null) return null;
  const mfaEnrolled = userHasVerifiedFactor({ factors: seen.factors });
  // Required only by an enrolled authenticator (HI-6, as in mfaFromPolicy).
  let mfaSatisfied = !mfaEnrolled;
  if (mfaEnrolled) {
    try {
      mfaSatisfied = (await seen.level()) === 'aal2';
    } catch {
      // Unreadable: not aal2 (fail closed).
      mfaSatisfied = false;
    }
  }
  return {
    organizationId: null,
    userId: seen.userId,
    supabase: seen.supabase,
    mfaRequired: mfaEnrolled,
    mfaSatisfied,
    mfaEnrolled,
  };
}

/**
 * Whether the session the request's auth cookie holds has an access token
 * that may still be good (lib/auth/api-refusal.ts tokenMayStillBeCurrent):
 * the cookie read as @supabase/ssr reads it (lib/supabase/auth-cookie.ts),
 * with no client, no network call and no cookie written. False for a cookie
 * that does not read as a session. Used only to choose between the 401 and
 * the retryable 503 when the auth server gave no verdict.
 */
async function cookieSessionMayStillBeCurrent(
  cookieHeader: string,
  nowMs: number,
): Promise<boolean> {
  const cookies = parseCookieHeader(cookieHeader);
  const token = await accessTokenFromAuthCookie(
    (name) => cookies.find((c) => c.name === name)?.value,
    authCookieKey(env.NEXT_PUBLIC_SUPABASE_URL),
  );
  return token !== null && tokenMayStillBeCurrent(token, nowMs);
}

/**
 * The Supabase SSR client's session cookie, `sb-<projectRef>-auth-token[.N]`.
 * Without one in the request there is no cookie session to read.
 */
const SUPABASE_AUTH_COOKIE_RE = /(?:^|;\s*)sb-[^=]+-auth-token(?:\.\d+)?=/;

/**
 * One warning per refused cookie write, so a refusal of the app's own traffic
 * (a proxy that renames the host or strips both headers, a browser that
 * misreports) shows in the runtime logs. Only a write that came with a session
 * cookie is logged: without one the answer was null anyway, and a bot's bare
 * POST is not news. The method, the path, Sec-Fetch-Site and the Origin's host
 * only (null when the header was absent): never the query string, a cookie or
 * a token.
 */
function logRefusedCrossSiteWrite(req: Request): void {
  let path = '(unreadable)';
  try {
    path = new URL(req.url).pathname;
  } catch {
    // Keep the placeholder.
  }
  const origin = req.headers.get('origin');
  let originHost: string | null = null;
  if (origin !== null) {
    try {
      originHost = origin === 'null' ? 'null' : new URL(origin).host || '(no host)';
    } catch {
      originHost = '(unreadable)';
    }
  }
  console.warn('[api-context] refused a cookie-authenticated write not sent from this origin', {
    method: req.method,
    path,
    secFetchSite: req.headers.get('sec-fetch-site')?.slice(0, 32) ?? null,
    originHost: originHost?.slice(0, 255) ?? null,
  });
}

/**
 * One info line per request refused because its session still owes the
 * authenticator code (docket S43a), so the refusal of a real person's phone or
 * tab shows in the runtime logs. Info, not a report: a phone that is not
 * updated yet makes a few of these a minute at its code screen, and that is
 * the rule working, not a fault. The method, the path and which way the
 * session came (bearer or cookie): never the query string, a token, a cookie
 * or an address.
 */
function logStepUpRefused(req: Request | undefined, via: 'bearer' | 'cookie'): void {
  let path = '(unreadable)';
  try {
    if (req) path = new URL(req.url).pathname;
  } catch {
    // Keep the placeholder.
  }
  console.info('[api-context] refused a session that still owes its authenticator code', {
    method: req?.method ?? '(none)',
    path,
    via,
  });
}

/**
 * Builds a ServiceContext for use inside an API route handler. Two paths:
 *
 *   1. Cookie-based (web fetches from the dashboard) — uses the SSR
 *      Supabase client. This is what the original implementation did.
 *
 *   2. Bearer-token (mobile or other native callers) — when the request
 *      carries `Authorization: Bearer <access_token>`, we build a fresh
 *      Supabase client bound to that JWT. Lets the React Native app hit
 *      our API routes without a cookie jar.
 *
 * Returns null when neither path resolves a user — the caller should
 * 401. Redirect-to-/signin behavior is intentionally NOT done here
 * because API routes don't have a useful redirect target.
 *
 * Two nulls are marked on the request (lib/auth/api-refusal.ts), and a route
 * that answers its null through signedOutAnswer (server/lib/api-signed-out.ts)
 * says so: `auth_unavailable` when the auth server gave no verdict on a token
 * that may be good (a retryable 503 instead of the 401), and
 * `account_disabled` when the verified identity's account is disabled (the
 * route's 401 body plus `reason: 'account_disabled'`). Every other null leaves
 * no mark.
 *
 * The cookie path also returns null for a write (any method but GET, HEAD and
 * OPTIONS) that a browser did not send from a page of this origin, before the
 * session is read: another origin, one it will not name, or neither Origin nor
 * Sec-Fetch-Site at all (docket S14, lib/auth/cross-site-request.ts). Pass the
 * request the route received, or one built from it with the same method, URL
 * and headers: the rule reads all three.
 *
 * Both paths return null, right after the identity check and before anything
 * is read, for an account with a verified authenticator factor whose session
 * is not aal2 (docket S43a, core stepUpOwed): a password alone reads nothing
 * through the API. Before, the session was only labelled (mfaRequired,
 * mfaSatisfied) and the refusal was left to assertPermission, which the
 * snapshot, the order reads and the exports never call. Null, not a 403:
 * every route answers it as its own 401, and phones already installed retry a
 * 401 and keep their queued work, where a 403 would drop it. The level is the
 * validated user's own: the bearer token's claim, or on the cookie path the
 * verified token of a session whose subject is the user getUser() returned
 * (cookieSessionLevel), so a cookie that refreshes into another account's
 * session mid-request reads as not aal2, for the refusal and the label alike.
 * `opts.allowStepUpPending` skips that one refusal, for a route that must
 * answer before the code (AAL1_ROUTES in src/test/api-step-up.guard.test.ts,
 * the only files allowed to pass it). Such a route gets the context as
 * before, labelled mfaSatisfied false, so assertPermission still refuses it
 * every permission.
 */
export async function withApiContext(
  req?: Request,
  opts?: { allowStepUpPending?: true },
): Promise<ServiceContext | null> {
  const ctx = await buildApiContext(req, opts);
  // ═══ THE PAGE THAT SENT THIS WAS DRAWN FOR THIS ORGANIZATION ═══
  //
  // A dashboard page names the organization it was drawn for on its calls to
  // these routes (lib/page-organization/header.ts). The account's organization
  // is one value shared by every tab, so when the page names another than the
  // one resolved above, this call is for a page that is not showing that
  // organization: no context, on either path, before the route reads or
  // writes anything. The mark turns the route's signed-out answer into one 409
  // with the fixed sentence (server/lib/api-signed-out.ts), never its 401.
  //
  // A link or a window the page opens to these routes (a report file, an
  // export, a print page) is loaded by the browser itself and carries no
  // header; the page names its organization in the address instead
  // (PAGE_ORGANIZATION_PARAM), and it is held to the same comparison. Either
  // one naming another organization is a difference.
  //
  // Compared and nothing else: the organization above came from the caller's
  // own membership (the default one, or X-Organization-Id once membership in
  // it is verified) and is never taken from the header or the parameter. A
  // call that names no page organization (the phone, anything that is not a
  // dashboard page, a link from before this) is answered exactly as before.
  if (ctx && req && pageNamesAnotherOrganization(req, ctx.organizationId)) {
    logPageOrganizationRefused(req);
    noteApiRefusal(req, 'organization_changed');
    return null;
  }
  return ctx;
}

/** The header, or the address's parameter, names another organization than the resolved one. */
function pageNamesAnotherOrganization(req: Request, organizationId: string): boolean {
  if (pageOrganizationDiffers(req.headers.get(PAGE_ORGANIZATION_HEADER), organizationId)) {
    return true;
  }
  let named: string[] = [];
  try {
    // Every value, as two header values would be: a repeated parameter is
    // refused when any one of them names another organization.
    named = new URL(req.url).searchParams.getAll(PAGE_ORGANIZATION_PARAM);
  } catch {
    // An address that cannot be read names nothing.
  }
  return named.some((value) => pageOrganizationDiffers(value, organizationId));
}

/**
 * One info line per call refused because its page was drawn for another
 * organization, so the refusal shows in the runtime logs: the line an action's
 * refusal writes (lib/auth/page-organization.ts), with the method and the
 * path, never the query string, an id, a token or a cookie.
 */
function logPageOrganizationRefused(req: Request): void {
  let path = '(unreadable)';
  try {
    path = new URL(req.url).pathname;
  } catch {
    // Keep the placeholder.
  }
  console.info(PAGE_ORGANIZATION_REFUSED_LOG, {
    method: req.method,
    path,
  });
}

/**
 * The answer for a session that owes its authenticator code, on a route that
 * answers before the code (allowStepUpPending), when get_request_context gave
 * no usable answer: no context, marked as the same retryable 503
 * `context_unavailable` an auth server that gave no verdict gets
 * (lib/auth/api-refusal.ts). The tables the separate reads would ask are not
 * on the database's list for such a session, so asking them could only fail
 * in another way.
 */
function contextUnavailableBeforeCode(req: Request | undefined): null {
  noteApiRefusal(req, 'auth_unavailable');
  return null;
}

/** The context itself: withApiContext above, before the page organization is compared. */
async function buildApiContext(
  req?: Request,
  opts?: { allowStepUpPending?: true },
): Promise<ServiceContext | null> {
  // A mark from an earlier judgment of the same request never carries over.
  forgetApiRefusal(req);
  if (req) noMembershipSeen.set(req, null);
  const bearer = bearerTokenFrom(req);

  if (bearer) {
    // Bearer path: validate the JWT against the Auth API and bind a
    // fresh client to it so subsequent queries enforce that user's RLS.
    const adminAuth = createSupabaseClient<Database>(
      env.NEXT_PUBLIC_SUPABASE_URL,
      env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    );
    const { data: userRes, error } = await adminAuth.auth.getUser(bearer);
    if (error || !userRes.user) {
      // The auth server gave no verdict on a token that may be good: the
      // route answers a retryable 503, not a 401 (lib/auth/api-refusal.ts).
      // A malformed or expired token keeps its 401 even then.
      if (authCheckDidNotAnswer(error) && tokenMayStillBeCurrent(bearer, Date.now())) {
        noteApiRefusal(req, 'auth_unavailable');
      }
      return null;
    }

    // THE AUTHENTICATOR CODE (docket S43a). The factors are GoTrue's answer for
    // this token's user; the level is the token's own claim, safe to read now
    // that GoTrue accepted the token. Refused before the client below exists,
    // so nothing is read for it.
    const bearerAal = aalFromJwt(bearer);
    if (!opts?.allowStepUpPending && stepUpOwed(userRes.user.factors, bearerAal)) {
      logStepUpRefused(req, 'bearer');
      return null;
    }
    // The bearer client has no stored session, so the MFA label reads the
    // level from the token itself too (already verified above by
    // adminAuth.auth.getUser(bearer)).
    const level: SessionLevelReader = async () => bearerAal;

    const supabase = createSupabaseClient<Database>(
      env.NEXT_PUBLIC_SUPABASE_URL,
      env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      {
        // The guard refuses a PostgREST URL too long to succeed instead of
        // letting it fail after ~7 s of retries (see url-length-guard.ts).
        global: {
          headers: { Authorization: `Bearer ${bearer}` },
          fetch: guardedServerSupabaseFetch,
        },
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    const requestedOrgId = req?.headers.get('x-organization-id') ?? null;

    // One round trip for membership, account status, MFA policy, modules and
    // permissions. Falls through to the reads below whenever it cannot answer.
    const fast = await resolveApiContextFromBundle(supabase, userRes.user.id, requestedOrgId);
    const seen: NoMembershipSeen = {
      userId: userRes.user.id,
      supabase: supabase as unknown as ServiceContext['supabase'],
      factors: userRes.user.factors,
      level,
    };
    if (fast) {
      if (!fast.ok) {
        if (fast.disabled) return refusedAsDisabled(req);
        return fast.noMembership ? noteNoMembership(req, seen) : null;
      }
      return withPolicyMark(
        holdMembership<ServiceContext>(
          {
            organizationId: fast.organizationId,
            userId: userRes.user.id,
            role: fast.role,
            permissions: fast.permissions,
            supabase,
            ...(await mfaFromPolicy(fast.mfaPolicy, fast.role, userRes.user.factors, level)),
            enabledModules: fast.enabledModules,
          },
          fast.held,
        ),
        policyNotReadFrom(fast.held.organization),
      );
    }

    // A route that answers before the code, and a session that owes it: the
    // one call gave no usable answer, and the separate reads are not made for
    // this session. The route answers its retryable 503 context_unavailable.
    if (opts?.allowStepUpPending && stepUpOwed(userRes.user.factors, bearerAal)) {
      return contextUnavailableBeforeCode(req);
    }

    // Status and membership in parallel (memberAndStatus). The status read is
    // NOT free on this path: pickActiveMembership returns before touching
    // user_profiles whenever an org header is present, which is every mobile
    // request. Issuing both at once keeps the added latency off the hot path.
    const member = await memberAndStatus(supabase, userRes.user.id, requestedOrgId, req);
    if (member === NO_MEMBERSHIP) return noteNoMembership(req, seen);
    if (!member) return null;
    const mfa = await resolveApiMfaState(
      supabase,
      member.organization_id as string,
      member.role as Role,
      userRes.user.factors,
      level,
    );
    const enabledModules = await resolveApiEnabledModules(
      supabase,
      member.organization_id as string,
    );
    const permissions = await loadEffectivePermissions(
      supabase,
      member.organization_id as string,
      userRes.user.id,
      member.role as Role,
    );
    return withPolicyMark(
      {
        organizationId: member.organization_id as string,
        userId: userRes.user.id,
        role: member.role as Role,
        permissions,
        supabase,
        mfaRequired: mfa.mfaRequired,
        mfaSatisfied: mfa.mfaSatisfied,
        mfaEnrolled: mfa.mfaEnrolled,
        enabledModules,
      },
      mfaPolicyWasUnread(mfa),
    );
  }

  // Cookie path (existing web flow). Mirrors the bearer path's
  // default_organization_id preference via pickActiveMembership so a web
  // session with multiple memberships lands on the user's intended org
  // (parity with loadSessionAndContext used by RSC). An `X-Organization-Id`
  // header is honored if present so a cookie-authed client can request a
  // specific org (membership is verified before use).
  //
  const cookieHeader = req?.headers.get('cookie') ?? '';
  const hasSessionCookie = SUPABASE_AUTH_COOKIE_RE.test(cookieHeader);

  // A write a browser did not send from a page of this origin is refused first
  // (docket S14): another origin, one it will not name, or neither Origin nor
  // Sec-Fetch-Site (fail closed: every supported browser sends Origin on a
  // write). The browser attaches the session cookie whatever page made the
  // request, and SameSite=Lax still lets a page on a sibling subdomain post
  // with it; a route handler gets no Origin check from the framework the way a
  // server action does. Null is every caller's signed-out answer, so the
  // refusal needs no route change, and nothing below (getUser, the context
  // RPC) runs for it.
  if (req && refusesCrossSiteCookieWrite(req)) {
    if (hasSessionCookie) logRefusedCrossSiteWrite(req);
    return null;
  }

  // Fast-path: short-circuit when the request carries no Supabase auth
  // cookie at all. Without this, anonymous requests to any /api/*
  // endpoint paid a ~500-700ms round trip to supabase.auth.getUser()
  // just to be told "no user, 401". The Supabase SSR client uses
  // cookies named `sb-<projectRef>-auth-token[.N]`; if zero such
  // cookies are present we already know there's no session and can
  // skip the network call entirely. Anonymous /api/ai/chat now 401s
  // in <50ms instead of ~676ms (measured in production).
  if (!hasSessionCookie) {
    return null;
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (!user) {
    // As on the bearer path: no verdict from the auth server is a retryable
    // 503, and only for a session whose access token may still be good. A
    // cookie that does not read as a session, or whose access token is
    // malformed or already expired (its refresh then failed too), keeps the
    // 401 it has always had.
    if (
      authCheckDidNotAnswer(userError) &&
      (await cookieSessionMayStillBeCurrent(cookieHeader, Date.now()))
    ) {
      noteApiRefusal(req, 'auth_unavailable');
    }
    return null;
  }

  // The level of THIS user's own session (cookieSessionLevel), read at most
  // once and only when a rule needs it: the refusal below and the MFA label
  // further down take the same answer.
  let levelRead: Promise<SessionAal> | undefined;
  const level: SessionLevelReader = () => (levelRead ??= cookieSessionLevel(supabase, user.id));

  // The same rule as the bearer path, with this user's own level, before the
  // context read below (docket S43a).
  if (!opts?.allowStepUpPending && (await owesStepUp(user.factors, level))) {
    logStepUpRefused(req, 'cookie');
    return null;
  }

  const requestedOrgId = req?.headers.get('x-organization-id') ?? null;

  // Same one round trip as the bearer branch above.
  const fast = await resolveApiContextFromBundle(supabase, user.id, requestedOrgId);
  const seen: NoMembershipSeen = { userId: user.id, supabase, factors: user.factors, level };
  if (fast) {
    if (!fast.ok) {
      if (fast.disabled) return refusedAsDisabled(req);
      return fast.noMembership ? noteNoMembership(req, seen) : null;
    }
    return withPolicyMark(
      holdMembership<ServiceContext>(
        {
          organizationId: fast.organizationId,
          userId: user.id,
          role: fast.role,
          permissions: fast.permissions,
          supabase,
          ...(await mfaFromPolicy(fast.mfaPolicy, fast.role, user.factors, level)),
          enabledModules: fast.enabledModules,
        },
        fast.held,
      ),
      policyNotReadFrom(fast.held.organization),
    );
  }

  // The same hold as the bearer branch above: no separate reads for a session
  // that owes its code on a route that answers before it.
  if (opts?.allowStepUpPending && (await owesStepUp(user.factors, level))) {
    return contextUnavailableBeforeCode(req);
  }

  // Same parallel reads and the same order of answers as the bearer branch
  // above (memberAndStatus).
  const member = await memberAndStatus(supabase, user.id, requestedOrgId, req);
  if (member === NO_MEMBERSHIP) return noteNoMembership(req, seen);
  if (!member) return null;

  const mfa = await resolveApiMfaState(
    supabase,
    member.organization_id as string,
    member.role as Role,
    user.factors,
    level,
  );
  const enabledModules = await resolveApiEnabledModules(supabase, member.organization_id as string);
  const permissions = await loadEffectivePermissions(
    supabase,
    member.organization_id as string,
    user.id,
    member.role as Role,
  );
  return withPolicyMark(
    {
      organizationId: member.organization_id as string,
      userId: user.id,
      role: member.role as Role,
      permissions,
      supabase,
      mfaRequired: mfa.mfaRequired,
      mfaSatisfied: mfa.mfaSatisfied,
      mfaEnrolled: mfa.mfaEnrolled,
      enabledModules,
    },
    mfaPolicyWasUnread(mfa),
  );
}
