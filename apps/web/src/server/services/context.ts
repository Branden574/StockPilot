import 'server-only';

import { cache } from 'react';

import { enforcedMfaPolicy, readOrganizationMfaPolicy } from '@/lib/auth/mfa-policy';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import {
  getVerifiedSessionClaimsForRequest,
  readVerifiedSessionClaimsOf,
} from '@/lib/auth/verified-claims';
import {
  heldMembership,
  modulesFromMembership,
  orgRowFromMembership,
} from '@/lib/auth/request-context-bundle';
import { keepContextFactorListRead } from '@/lib/auth/context-factor-list';
import { requireOrgContext } from '@/lib/auth/session';
import { sharingFactorsRead } from '@/lib/auth/step-up-gate';
import { PLACEMENT_KINDS, PLACEMENT_TYPES, SYSTEM_KINDS } from '@/lib/locations/groups';
import {
  PAGE_ORGANIZATION_CHANGED_COPY,
  PAGE_ORGANIZATION_CHANGED_REASON,
} from '@/lib/page-organization/header';
import {
  getMfaFactorsForRequest,
  getModulesForRequest,
  getOrgRowForRequest,
  type OrgRow,
} from '@/lib/dashboard/request-cache';
import { factorsOf, type MfaFactorList } from '@/lib/auth/mfa-factors';
import { createClient } from '@/lib/supabase/server';

import type { Permission, PlanId, Role } from '@stockpilot/core';
import { can, isAdminRole, PERMISSION_REFUSED_COPY, isUnlimited, MODULE_REGISTRY, PLANS, resolveEffectivePlan, type OrgBillingState } from '@stockpilot/core';
import type { ModuleId } from '@stockpilot/core';

/**
 * Cheap context-resolution timing. Emitted as a structured debug log only
 * when `DEBUG_CONTEXT_TIMING` is truthy, so it's a no-op in normal prod.
 * The label/duration are the units a Server-Timing header would carry, so
 * a caller (e.g. a route/layout) can forward them if desired. Non-breaking.
 */
function logContextTiming(label: string, startMs: number): void {
  if (!process.env.DEBUG_CONTEXT_TIMING) return;
  const dur = Math.round((performance.now() - startMs) * 100) / 100;
  console.info(`[context.timing] ${label}=${dur}ms`);
}

export interface ServiceContext {
  organizationId: string;
  userId: string;
  role: Role;
  /**
   * Effective permission set = static role defaults with org-level role +
   * per-user overrides applied. Consult via `can(ctx, perm)` / the
   * `assertPermission(ctx, perm)` below — not the static role map —
   * so configurable overrides take effect. Optional: the real auth builders
   * (withContext / withApiContext) always set it; synthetic system contexts
   * (cron, callbacks, tests) omit it and fall back to static role defaults.
   */
  permissions?: Set<Permission>;
  supabase: Awaited<ReturnType<typeof createClient>>;
  /**
   * Whether the user's session must satisfy MFA AAL2 before any
   * permission gate fires. Computed once at context build time:
   * true when the org's mfa_policy demands it for this role OR when
   * the user has a verified TOTP factor enrolled (HI-6 — an enrolled
   * factor must be satisfied regardless of org policy, or a stolen
   * password alone signs in untouched under an 'optional' policy).
   */
  mfaRequired: boolean;
  /** True only when the session is currently at AAL2. */
  mfaSatisfied: boolean;
  /**
   * True when the user has at least one VERIFIED TOTP factor. Decides the
   * error shape when the gate fires: enrolled users get
   * `reason: 'aal2_required'` (step up in place via useStepUp / the mobile
   * challenge screen), unenrolled users keep `reason: 'mfa_required'`
   * (enroll first). Optional: synthetic system contexts omit it and are
   * treated as unenrolled.
   */
  mfaEnrolled?: boolean;
  /**
   * Modules enabled for this org; core modules are always treated as
   * enabled even if absent.
   *
   * Ask through `isModuleEnabled` / `assertModuleEnabled` (or `has`). When the
   * organization's module rows could not be read, a request builder holds the
   * UnreadableModuleSet of lib/modules/module-state here: asking about a
   * module whose state is unknown, or listing the set, throws
   * ModulesUnavailableError instead of answering "off".
   */
  enabledModules: Set<ModuleId>;
  /**
   * Set by `withContext()` alone: the cookie-bound client it created for this
   * request, i.e. the same session the request-cached readers in
   * lib/dashboard/request-cache query with. `getWarehouseAccess` shares those
   * cached reads only while `supabase` IS this client. A Bearer, service-role
   * or synthetic context never sets it and keeps querying with its own client,
   * because the cookie client is anon on a cookie-less request (the 2026-07-20
   * fix, a6a5e10b: every warehouse-scoped mobile user read as unassigned).
   */
  cookieClient?: Awaited<ReturnType<typeof createClient>>;
  /**
   * True only for the context a scheduled job runs under (the shared
   * `loadSystemContext` in lib/system-context.ts).
   * Such a context BORROWS an owner's or admin's `userId`, because service
   * code needs a user to attribute writes to; the person did not act.
   * `audit()` stamps `metadata.is_system` on every row written under it, so
   * readers (the platform console's Last active, the anomaly monitor) can
   * tell the job from the person. The request builders never set it.
   *
   * DESCRIPTIVE ONLY: it says who acted, never what is allowed. No check may
   * be granted or skipped on it.
   */
  isSystem?: boolean;
}

/**
 * The organization row for the MFA gate, or null when its read FAILED: the
 * answer a hidden row gives, which enforcedMfaPolicy holds to the strictest
 * policy. Logged, as the gate's catch below logs every other failure.
 *
 * The strictest policy, not "unsatisfied whatever the session": that would be
 * stricter than any policy an organization can have, and would answer a
 * member at aal2, whom every policy lets through, "MFA required" when no code
 * can help. all_required lets through only a member with an authenticator at
 * aal2, and every other policy lets that member through too, so nothing passes
 * here that the unread policy would refuse. The factor list keeps its own
 * rule: a list that cannot be read still lands in the catch.
 */
async function orgRowOrUnreadable(
  readOrgRow: () => OrgRow | null | Promise<OrgRow | null>,
): Promise<OrgRow | null> {
  try {
    return await readOrgRow();
  } catch (err) {
    console.error('[resolveMfaState] failed:', err);
    return null;
  }
}

/**
 * The MFA gate inputs, taken as reads the caller has ALREADY STARTED.
 *
 * `factorsRead` is a promise rather than a call on purpose. React `cache()` does
 * not memoize inside a Server Action or a Route Handler, so calling
 * getMfaFactorsForRequest() here again would be a second GoTrue round trip, not
 * the one withContext() started before the org context resolved. Both reads are
 * awaited inside the try: a factor list that fails lands in the catch and fails
 * closed; an organization row that fails is held to the strictest policy
 * (orgRowOrUnreadable above).
 */
async function resolveMfaState(
  role: Role,
  readOrgRow: () => OrgRow | null | Promise<OrgRow | null>,
  factorsRead: Promise<MfaFactorList>,
  // The member the context resolved: the factor list and the claims count
  // only as THEIR session's.
  userId: string,
): Promise<{
  mfaRequired: boolean;
  mfaSatisfied: boolean;
  mfaEnrolled: boolean;
  /** The organization's policy was not read (POLICY_UNREAD_CONTEXTS below). */
  policyUnread?: true;
}> {
  try {
    // The org row (incl. mfa_policy) comes from the membership that resolved the
    // context when it can, else from the request-cached helper the dashboard
    // layout shares. The factor list has been in flight since before the
    // context resolved (see withContext).
    const [org, factorList] = await Promise.all([orgRowOrUnreadable(readOrgRow), factorsRead]);
    // Only THIS member's list says whether they have an authenticator (S43a,
    // review round s43ar). The list is a read of the cookie session, and a load
    // can refresh it into another account (see the claims note below): the
    // list of an account with no factor read as "not enrolled", which under an
    // 'optional' policy is "not required", and assertPermission let the
    // enrolled member through at AAL1. Started before the context, the list
    // loads alongside its identity read; this holds whatever the order. A list
    // of another account is no answer, so the gate fails CLOSED, as for an
    // unreadable one.
    const factors = factorsOf(factorList, userId);
    if (!factors) return { mfaRequired: true, mfaSatisfied: false, mfaEnrolled: false };
    // A row this member cannot read, hidden or failed, is held to the STRICTEST
    // policy, never 'optional' (see lib/auth/mfa-policy.ts).
    const policy = enforcedMfaPolicy(org);
    // Hidden, failed, or a value that is not a policy: held to the strictest
    // policy above, and the context says so (mfaGateError below).
    const unread = readOrganizationMfaPolicy(org) === null ? ({ policyUnread: true } as const) : {};
    const policyRequired =
      policy === 'all_required' ||
      (policy === 'admins_required' && isAdminRole(role));
    // ENROLLMENT ESCALATES (HI-6): a user who HAS a verified TOTP factor must
    // satisfy it regardless of org policy. Without this, org policy alone
    // drove enforcement, so an attacker holding only the password of a
    // TOTP-enrolled user signed in at AAL1 untouched under the default
    // 'optional' policy. An UNREADABLE list rejects (getMfaFactorsForRequest
    // throws, #229) and lands in the catch below: never "not enrolled".
    const hasVerifiedFactor = factors.some((f) => f.status === 'verified');
    const mfaRequired = policyRequired || hasVerifiedFactor;
    if (!mfaRequired) {
      return { mfaRequired: false, mfaSatisfied: true, mfaEnrolled: false, ...unread };
    }
    // SHORT-CIRCUIT: a user with NO verified factor can never be at AAL2, so
    // skip the assurance-level read and fail closed directly (only reachable
    // via the policy branch). Only when a verified factor exists do we read
    // the level to confirm the session actually stepped up. Same fail-closed
    // outcome as before, fewer reads.
    if (!hasVerifiedFactor) {
      return { mfaRequired: true, mfaSatisfied: false, mfaEnrolled: false, ...unread };
    }
    // The access token's `aal` claim once its signature checks out (a local
    // ES256 check, no Auth round trip), never the cookie decoded unchecked:
    // getAuthenticatorAssuranceLevel() did that and read the stored user
    // object, which auth-js logs as insecure on a server client. An
    // unverifiable token is not AAL2. Request-cached: in a page render this
    // is the read the dashboard layout started first thing, so a cold key
    // set is fetched once, alongside the layout's reads, not again here after
    // the factor list. In a Server Action it reads afresh.
    //
    // And only as the session of the member the context resolved (S43a review
    // round 1). In a Server Action this read loads the cookie session AFTER the
    // context settled, and a load refreshes the session with the cookie's own
    // refresh token when the cookie's own `expires_at` says so; nothing signs
    // either field. A member's password alone (an aal1 token), beside another
    // account's aal2 refresh token, verified the other account's aal2 here.
    const claims = await getVerifiedSessionClaimsForRequest();
    return {
      mfaRequired: true,
      mfaSatisfied: claims?.userId === userId && claims.aal === 'aal2',
      mfaEnrolled: true,
      ...unread,
    };
  } catch (err) {
    // Fail CLOSED — assume MFA is required and unsatisfied. A flaky
    // factor list must NOT silently let an admin bypass MFA (a flaky org
    // lookup is held to the strictest policy above, never to a lesser one).
    // The user sees a clear "MFA required" error instead of silent bypass;
    // matches enterprise expectations from the org MFA policy.
    console.error('[resolveMfaState] failed:', err);
    return { mfaRequired: true, mfaSatisfied: false, mfaEnrolled: false };
  }
}

export const withContext = cache(async (): Promise<ServiceContext> => {
  const startMs = performance.now();
  // STARTED BEFORE THE CONTEXT RESOLVES. The factor list is a GoTrue
  // /auth/v1/user round trip that needs nothing from the org context, and it
  // used to wait for get_request_context() to answer first: two Supabase
  // calls in series on every page and action. Calls from Vercel to Supabase
  // stall for 1 to 8 s at Supabase's entry point on 3 to 5% of weekday calls
  // (logs, 2026-09-22; Postgres itself is fast). In series a request waited
  // for the SUM of the two calls, stalls included; overlapped it waits for the
  // slower one.
  //
  // The rejection is observed HERE, at creation: requireOrgContext() can
  // redirect (signed out, disabled, no organization) and leave this promise
  // behind, and an unobserved rejection would surface as an unhandled one.
  // Observing it does not swallow it: resolveMfaState awaits the SAME promise
  // and fails closed on it. Promise.resolve() because a stubbed reader need
  // not return a promise.
  //
  // KNOWN, INTENDED SIDE EFFECT: this GoTrue read now runs even for a request
  // that requireOrgContext() is about to redirect (signed out, disabled). For
  // a REVOKED session auth-js turns GoTrue's session_not_found into
  // AuthSessionMissingError and removes the local session, so in an action or
  // route handler a disabled user's auth cookies can be cleared a moment
  // earlier than before. That only signs out a session that is already dead;
  // it is not a regression.
  const factorsRead = Promise.resolve(getMfaFactorsForRequest());
  factorsRead.catch(() => {});
  // OFFERED TO THE CONTEXT'S OWN GATE. requireOrgContext() sends a member who
  // still owes an authenticator code to /signin/mfa, and for a session that is
  // not at aal2 it decides that on this same factor list. Inside a Server
  // Action cache() does not memoize, so without the offer the gate would make
  // a second GoTrue round trip for the list this function has under way.
  const ctx = await sharingFactorsRead(factorsRead, () => requireOrgContext());
  const supabase = await createClient();
  // ONE get_request_context() PER ACTION. The membership that just resolved
  // the context already holds the org row and the module set. Asking the
  // request-cached helpers instead re-ran the RPC twice more inside every
  // Server Action (cache() does not memoize there): three RPCs and three
  // snapshots per action. Same rows, same snapshot, same rules: the helpers
  // below use the SAME conversions, and they still answer whenever the
  // membership is not held (legacy reads, a hidden organization row).
  const held = heldMembership(ctx);
  // PARALLELIZE: the MFA-state resolution and the enabled-modules read are
  // independent. Run them concurrently instead of sequentially. The modules
  // read, when not held, goes through the request-cached `getModulesForRequest`
  // so the dashboard layout and `withContext` share ONE `organization_modules`
  // round-trip per render. Rows that could not be read are logged there and
  // held as UNKNOWN, never as "off" and never as a wider entitlement than the
  // reads showed: asking about such a module throws ModulesUnavailableError
  // (lib/modules/module-state), the same state the API context holds.
  const [{ mfaRequired, mfaSatisfied, mfaEnrolled, policyUnread }, enabledModules] =
    await Promise.all([
      resolveMfaState(
        ctx.role,
        () => orgRowFromMembership(held) ?? getOrgRowForRequest(ctx.organizationId),
        factorsRead,
        ctx.userId,
      ),
      modulesFromMembership(held) ?? getModulesForRequest(ctx.organizationId),
    ]);
  logContextTiming('withContext', startMs);
  const serviceContext: ServiceContext = {
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    role: ctx.role,
    permissions: ctx.permissions,
    supabase,
    mfaRequired,
    mfaSatisfied,
    mfaEnrolled,
    enabledModules,
    cookieClient: supabase,
  };
  if (policyUnread) POLICY_UNREAD_CONTEXTS.add(serviceContext);
  // The factor list read this context started, for an action that looks at
  // the factors' names (lib/auth/context-factor-list): no second GoTrue round
  // trip. Kept beside the context, which is unchanged.
  keepContextFactorListRead(serviceContext, factorsRead);
  return serviceContext;
});

/**
 * WHICH PAGE AND SERVER ACTION CONTEXTS WERE BUILT WITHOUT READING THE POLICY.
 *
 * withContext() holds a policy it could not read (the organization row came
 * back hidden, failed, or carried a value that is not a policy) to the
 * strictest one, so the context's labels read exactly like a member whose
 * organization requires an authenticator. Such a member with no verified
 * authenticator gets a context only where set-up is not asked
 * (requireOrgContext() refuses them everywhere else with the could-not-check
 * error, lib/auth/step-up-gate.ts): the security and profile pages, and a
 * session whose token says aal2. There the service gate tells the two apart
 * (mfaGateError below).
 *
 * Kept beside the context, not on it, so the context keeps exactly its fields
 * and values. Only the object withContext() returned is in the set; a copy
 * (`{ ...ctx }`) is not, and gets the set-up answer, which refuses all the
 * same. In memory only.
 *
 * NOT THE API'S MARK. withApiContext marks its own contexts
 * (lib/auth/mfa-policy.ts markMfaPolicyUnread), and the API answers them
 * through the API context gate (server/lib/api-context-gate.ts), the one
 * place that sends the retryable answer the phone reads as "nothing was
 * written". A route handler maps a service error to its answer itself, so the
 * service gate keeps its 403 for an API context.
 */
const POLICY_UNREAD_CONTEXTS = new WeakSet<object>();

export class ServiceError extends Error {
  /**
   * Raw, potentially-sensitive detail behind an `internal_error` (e.g. a
   * PostgREST/Postgres error string carrying table/column/constraint/RLS-policy
   * names). Retained SERVER-SIDE for logging/Sentry; it is NEVER used as the
   * public `message` for an internal_error, so it cannot leak to an API or
   * server-action caller. (S13)
   */
  public readonly internalDetail?: string;
  /** The permission a `forbidden` refusal was missing; server-side only, never sent. */
  public missingPermission?: string;
  constructor(
    public code:
      | 'unauthenticated'
      | 'forbidden'
      | 'not_found'
      | 'validation_error'
      | 'plan_limit_exceeded'
      | 'module_disabled'
      | 'conflict'
      | 'internal_error',
    message: string,
    public details?: Record<string, unknown>,
  ) {
    // `internal_error` messages are routinely raw DB/PostgREST error text —
    // returning them to a client leaks schema (table/column/constraint/policy
    // names) and aids recon. Make the PUBLIC message generic and keep the raw
    // detail server-side. Every other code is app-authored and safe verbatim.
    const generic = 'An internal error occurred. Please try again.';
    super(code === 'internal_error' ? generic : message);
    this.name = 'ServiceError';
    if (code === 'internal_error' && message && message !== generic) {
      this.internalDetail = message;
    }
  }
}

/**
 * The refusal of a request from a page drawn for one organization that was
 * answered for another (lib/page-organization/header.ts has the whole of it).
 *
 * The active organization is one value per account, shared by every tab,
 * window and device. A dashboard page names the organization it was drawn
 * for on each Server Action call it makes; when that is not the organization
 * the request resolves to, the context is refused with this error where it is
 * resolved (lib/auth/session.ts, through lib/auth/page-organization.ts),
 * before a service is built, a permission is asked or a row is read or
 * written. So no action has to compare anything itself.
 *
 * A ServiceError, so every catch that answers a refusal the app wrote answers
 * this one as it stands: `conflict` (409 from a route), the fixed sentence,
 * and `details.reason: 'organization_changed'`, the reason the order screens
 * already read and word themselves (core orderRefusalCopy; the order
 * service's own check throws the same code and reason). It takes no argument
 * and names no organization: neither the one the page sent nor the one the
 * request resolved to.
 *
 * A function and not a subclass: ServiceError is not extended anywhere
 * (app/api/no-raw-error-text.guard.test.ts reads every construction by that
 * name). Code tells it apart by the code and the reason, as the order
 * screens do.
 */
export function pageOrganizationChangedError(): ServiceError {
  return new ServiceError('conflict', PAGE_ORGANIZATION_CHANGED_COPY, {
    reason: PAGE_ORGANIZATION_CHANGED_REASON,
  });
}

/**
 * The error thrown when the MFA gate fires. Two shapes, chosen by enrollment:
 *
 *   - ENROLLED (verified factor, session not stepped up): `reason:
 *     'aal2_required'` — the exact shape the useStepUp() modal already
 *     consumes at its wired sites, so the UI prompts for a TOTP code in
 *     place instead of telling an enrolled user to "enroll".
 *   - UNENROLLED (policy demands MFA, no factor yet): the original
 *     `reason: 'mfa_required'` shape, byte-for-byte — enroll first.
 *
 * And one case where nothing is returned: an UNENROLLED member of a page or
 * Server Action context built from a policy that was not read. There the
 * could-not-check error is thrown (see the first statement).
 *
 * EXPORTED because the gate is duplicated outside `assertPermission`: the
 * profile actions and the custom-fields service each re-check
 * `mfaRequired && !mfaSatisfied` themselves (deliberately — they are their
 * own entry points). Those copies used to hardcode the unenrolled shape,
 * which sent an ENROLLED user a "enroll in MFA" message and left the
 * step-up modal unfired. Any new copy of the gate must call this rather
 * than construct its own ServiceError.
 */
export function mfaGateError(ctx: Pick<ServiceContext, 'mfaEnrolled'>): ServiceError {
  // A page or Server Action context built from a policy that was not read
  // (POLICY_UNREAD_CONTEXTS above), for a member with no verified
  // authenticator: whether set-up is owed is not known, so the answer is that
  // their access could not be checked (OrganizationRowUnavailableError: the
  // action's try-again sentence, the page's "couldn't check your access"
  // card). THROWN here rather than returned, so every `throw mfaGateError(ctx)`
  // and every reader of the returned error's `details` refuses with it as
  // they stand. Still a refusal, at the same point: nothing passes and
  // nothing is written.
  if (!ctx.mfaEnrolled && POLICY_UNREAD_CONTEXTS.has(ctx)) {
    throw new OrganizationRowUnavailableError();
  }
  if (ctx.mfaEnrolled) {
    return new ServiceError(
      'forbidden',
      'Re-authenticate with MFA before performing this action.',
      { reason: 'aal2_required' },
    );
  }
  return new ServiceError(
    'forbidden',
    'Multi-factor authentication required. Enroll in MFA before performing this action.',
    { reason: 'mfa_required' },
  );
}

/**
 * The refusal for a missing permission: one plain sentence for the person, the
 * permission's name on `missingPermission` for code and logs. It is not in
 * `details`, so no answer carries it.
 */
export function permissionRefusal(permission: string): ServiceError {
  const e = new ServiceError('forbidden', PERMISSION_REFUSED_COPY);
  e.missingPermission = permission;
  return e;
}

export function assertPermission(ctx: ServiceContext, permission: Permission) {
  // MFA gate FIRST. If MFA is required (org policy, or the user's own
  // enrolled factor) and the session is at AAL1, no permission check
  // applies — the user must step up before doing anything privileged.
  // The dashboard layout already shows a banner pointing them to
  // /dashboard/settings/mfa (which doesn't go through assertPermission,
  // so enrollment still works at AAL1).
  if (ctx.mfaRequired && !ctx.mfaSatisfied) {
    throw mfaGateError(ctx);
  }
  if (!can(ctx, permission)) {
    throw permissionRefusal(permission);
  }
}

/**
 * Pass when the caller holds ANY ONE of `permissions`.
 *
 * For an action two different roles legitimately reach by two different
 * routes — e.g. creating a product group, which an item creator does from the
 * item form and a sports reviewer does from the linking tool. Demanding a
 * single permission there would gate a user out of a screen their OTHER
 * permission already let them open. The MFA step-up runs first, exactly as in
 * `assertPermission`; this widens WHICH permission satisfies the gate, never
 * whether a gate applies.
 */
export function assertAnyPermission(ctx: ServiceContext, permissions: readonly Permission[]) {
  if (ctx.mfaRequired && !ctx.mfaSatisfied) {
    throw mfaGateError(ctx);
  }
  if (permissions.some((p) => can(ctx, p))) return;
  throw permissionRefusal(permissions.join(' or '));
}

/**
 * Is `moduleId` on for this context? The one rule both helpers below apply.
 *
 * THROWS ModulesUnavailableError when the context could not read that
 * module's state (see ServiceContext.enabledModules): "could not check" is
 * never answered as false. A Server Action's catch answers it through
 * actionErrorResult, a route handler through internalErrorResponse or
 * answerModuleState, and a page reaches its error state with Try again.
 */
export function isModuleEnabled(
  ctx: Pick<ServiceContext, 'enabledModules'>,
  moduleId: ModuleId,
): boolean {
  if (ctx.enabledModules.has(moduleId)) return true;
  // Core modules are never gated — always available even if a row is missing.
  return MODULE_REGISTRY[moduleId]?.tier === 'core';
}

/**
 * The features whose turned-off sentence reads "are": every feature whose
 * display name is plural (owner decision 2026-12-07), and Kits, the name
 * people see for the bundles module. A singular or mass name (Receiving,
 * Shipping, API access) reads "<name> is".
 */
const MODULE_OFF_SUBJECT: Partial<Record<ModuleId, string>> = {
  books: 'Books are',
  rentals: 'Rentals are',
  bundles: 'Kits are',
  orders: 'Orders are',
  cycle_counts: 'Cycle counts are',
  procedures: 'Procedures are',
  purchase_orders: 'Purchase orders are',
  po_imports: 'PO imports are',
  suppliers: 'Suppliers are',
  public_requests: 'Public requests are',
  integrations: 'Integrations are',
  returns: 'Returns are',
  b2b_portal: 'B2B customer accounts are',
  maintenance_requests: 'Maintenance requests are',
  reports_advanced: 'Advanced reports are',
};

/**
 * What a person reads when a feature is turned off for their organization
 * (B158 o). It names the feature by its display name, never by the module's
 * id: this text reaches toasts and the phone's alerts as it is. Code decides
 * on the `module_disabled` code, never on this sentence.
 */
export function moduleTurnedOffMessage(moduleId: ModuleId): string {
  const subject = MODULE_OFF_SUBJECT[moduleId] ?? `${MODULE_REGISTRY[moduleId].title} is`;
  return `${subject} turned off for this organization.`;
}

export function assertModuleEnabled(ctx: ServiceContext, moduleId: ModuleId): void {
  if (isModuleEnabled(ctx, moduleId)) return;
  throw new ServiceError('module_disabled', moduleTurnedOffMessage(moduleId));
}

export function serviceErrorStatus(code: ServiceError['code']): number {
  switch (code) {
    case 'unauthenticated': return 401;
    case 'forbidden':
    case 'module_disabled': return 403;
    case 'not_found': return 404;
    // 400 for request-validation failures (the conventional choice, and what
    // routes adopting this helper should converge on); 409 reserved for true
    // state conflicts / plan limits.
    case 'validation_error': return 400;
    case 'conflict':
    case 'plan_limit_exceeded': return 409;
    default: return 500;
  }
}

/**
 * Re-queries the user's current role for (userId, organizationId) and
 * throws `forbidden` if it no longer matches what `ctx` was built with.
 *
 * Why this exists: `withContext()` is wrapped in React.cache, so role is
 * pinned for the lifetime of a single request. RLS enforces the *current*
 * role on every underlying query, so a stale `ctx.role` only matters for
 * application-layer branches that don't ride RLS — most importantly the
 * privilege checks in member management and billing. If an owner demotes
 * an admin mid-request, the in-flight admin call would still see
 * `role=admin` in the cached context and would pass `assertPermission`,
 * even though their NEW role no longer should.
 *
 * Call this at the top of any high-risk admin Server Action *after*
 * `assertPermission`. Cheap (one round-trip) and it kills the demote-mid-
 * request escalation window.
 */
/**
 * Hard-requires the *current* session to be at AAL2 (i.e. the user has
 * completed their MFA challenge in this session). Use as a step-up gate
 * on actions that mutate account-security state — unenrolling a factor,
 * changing the org MFA policy, resetting another user's MFA. The org's
 * `mfa_policy` is irrelevant here: even if the policy is `optional`,
 * the user must prove possession of a second factor before they're
 * allowed to weaken the security posture.
 *
 * Returns silently when AAL2 is satisfied. Throws a `forbidden`
 * `ServiceError` with `reason: 'aal2_required'` otherwise, which the
 * UI surfaces as a re-prompt CTA pointing at `/signin/mfa`.
 *
 * NOTE: a user with NO verified factors has `currentLevel === 'aal1'`
 * (because there's nothing to step up to). We treat that as "not AAL2"
 * — they shouldn't be calling MFA-mutating actions without an MFA
 * factor in the first place, and erring on the strict side keeps the
 * gate's semantics crisp.
 *
 * The level is the access token's `aal` claim, read only once the token's
 * signature checks out (lib/auth/verified-claims). A token that cannot be
 * verified (forged, expired, no session) is refused like an unreadable one.
 */
export async function assertCurrentAal2(ctx: ServiceContext): Promise<void> {
  // Only as the session of ctx's member (S43a review round 1): this read loads
  // the cookie session again, and a load can refresh it into another account's
  // session (see readVerifiedSessionClaimsOf). Another account's claims are
  // refused like unverifiable ones.
  const claims = await readVerifiedSessionClaimsOf(ctx.supabase, ctx.userId);
  if (!claims) {
    throw new ServiceError(
      'forbidden',
      'Could not verify your two-factor authentication state. Sign in again and try once more.',
      { reason: 'aal2_required' },
    );
  }
  if (claims.aal !== 'aal2') {
    throw new ServiceError(
      'forbidden',
      'Re-authenticate with MFA before changing security settings.',
      { reason: 'aal2_required' },
    );
  }
}

export async function assertRoleUnchanged(ctx: ServiceContext): Promise<void> {
  const { data, error } = await ctx.supabase
    .from('organization_members')
    .select('role')
    .eq('user_id', ctx.userId)
    .eq('organization_id', ctx.organizationId)
    .not('accepted_at', 'is', null)
    .maybeSingle();
  if (error || !data) {
    throw new ServiceError('forbidden', 'Membership no longer active.');
  }
  if ((data as { role: Role }).role !== ctx.role) {
    throw new ServiceError(
      'forbidden',
      'Your role changed during this request. Please reload and try again.',
    );
  }
}

/** A reservation against a `PlanLimitBudget`. Releasing it hands the slot back
 *  — for the row that took one and then failed for some other reason. */
export interface PlanLimitSlot {
  release(): void;
}

/**
 * A plan limit resolved once and then spent in memory, with the count
 * re-readable on demand.
 *
 * `assertPlanLimit` costs two round trips (the org's plan, then a COUNT), which
 * is right for a single create and wrong for a loop. `importItemsAction` calls
 * `InventoryService.create()` once per CSV row, so a 4-row file paid EIGHT
 * reads to answer the same question four times — measurably the largest single
 * cost in the import, and the reason the owner reported a 4-row file as slow.
 *
 * The budget answers it once and then tracks the headroom locally, so the
 * check stays per-row (the row that would cross the limit is still the row that
 * fails, with the same message) while the reads happen per-batch.
 *
 * `take()` is SYNCHRONOUS on purpose: rows run concurrently, and a reservation
 * that awaited anything could let two rows both see the last free slot.
 *
 * ENFORCEMENT LIVES HERE, NOWHERE ELSE. There is no DB constraint behind a plan
 * limit — no trigger, no check, nothing that would reject the insert. So a
 * budget held across a long loop is not merely stale, it is the ONLY thing
 * standing between two simultaneous imports and double the org's item
 * allowance. `refresh()` exists so a long-running caller can re-read the truth
 * between batches instead of trusting a snapshot it took minutes ago; see
 * `importItemsAction`, which calls it once per concurrency batch.
 */
export interface PlanLimitBudget {
  /** Reserve `n` slots, or null when the plan has no room for them. */
  take(n?: number): PlanLimitSlot | null;
  /**
   * Re-read the resource count and discard every outstanding reservation.
   *
   * Only safe to call with NOTHING in flight — it rebases the headroom on the
   * database's current truth, which already includes the rows this request has
   * written, so any slot still held would be counted twice.
   */
  refresh(): Promise<void>;
  /** True once the plan is full as of the last read — the caller should stop
   *  rather than keep asking, because no later row can fit either. */
  isFull(): boolean;
  /** The exact error `assertPlanLimit` throws when there is no room. */
  exceeded(): ServiceError;
}

/**
 * Resolves the org's effective plan and its CURRENT count for `resource`, and
 * returns a budget over the remaining headroom. Two round trips, once.
 *
 * A budget must never outlive the request that built it — it is a snapshot of a
 * count another request can move, and `refresh()` is how a long loop re-reads it.
 */
export async function planLimitBudget(
  ctx: ServiceContext,
  resource: 'items' | 'locations' | 'members',
): Promise<PlanLimitBudget> {
  const { data: org } = await ctx.supabase
    .from('organizations')
    .select(
      'plan, access_tier, billing_arrangement, stripe_subscription_id, trial_ends_at, trial_tier',
    )
    .eq('id', ctx.organizationId)
    .single();
  // Resolve the EFFECTIVE tier (admin override > stripe > trial > plan column),
  // so a platform-admin "access_tier" override (e.g. Comped Enterprise) lifts
  // the limits exactly as configured — the single source of truth.
  const plan: PlanId = resolveEffectivePlan((org as OrgBillingState | null) ?? { plan: null }).tier;
  const limit = PLANS[plan].limits[resource];
  const exceeded = () =>
    new ServiceError(
      'plan_limit_exceeded',
      `You've reached your ${PLANS[plan].name} plan limit of ${limit} ${resource}. Upgrade to add more.`,
      { plan, limit, resource },
    );
  const FREE_SLOT: PlanLimitSlot = { release: () => {} };
  // No count needed, and no accounting: an unlimited plan can never refuse.
  if (isUnlimited(limit)) {
    return {
      take: () => FREE_SLOT,
      refresh: async () => {},
      isFull: () => false,
      exceeded,
    };
  }

  const table =
    resource === 'items'
      ? 'inventory_items'
      : resource === 'locations'
        ? 'locations'
        : 'organization_members';

  /** The COUNT, re-runnable. `refresh()` needs the identical predicate the
   *  first read used, so it is built here rather than inline. */
  const readCount = async (): Promise<number> => {
    let query = ctx.supabase
      .from(table)
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', ctx.organizationId);

    if (resource === 'items' || resource === 'locations') {
      query = query.is('deleted_at', null);
    }
    if (resource === 'locations') {
      // The locations entitlement governs SITES — what pickers offer and the
      // Locations page's "Sites" tab shows. Racks/shelves/crates/areas and the
      // auto-created staging/unplaced buckets must not consume it (every
      // warehouse spawns 2 system rows; put-away creates racks freely). SQL
      // mirror of isSiteLocation() — the two .or() groups AND together, and
      // each keeps NULL rows (NOT IN drops NULLs on its own).
      // in-list-bound: fixed kind and type constants (a handful of literals)
      query = query
        .or(`kind.is.null,kind.not.in.(${[...SYSTEM_KINDS, ...PLACEMENT_KINDS].join(',')})`)
        .or(`type.is.null,type.not.in.(${PLACEMENT_TYPES.join(',')})`);
    }
    if (resource === 'members') {
      query = query.not('accepted_at', 'is', null);
    }

    const { count } = await query;
    return count ?? 0;
  };

  let used = await readCount();
  return {
    take(n = 1) {
      if (used + n > limit) return null;
      used += n;
      return {
        release: () => {
          used -= n;
        },
      };
    },
    // Rebases on the database, which already counts everything this request has
    // written — so this both picks up OTHER requests' inserts and drops our own
    // local tally, and must only be called with nothing in flight.
    refresh: async () => {
      used = await readCount();
    },
    isFull: () => used >= limit,
    exceeded,
  };
}

/**
 * Looks up the org's current plan and asserts that the relevant resource
 * count is below its plan limit. Throws a `plan_limit_exceeded` ServiceError
 * with a friendly message that the UI can surface as an upgrade nudge.
 */
export async function assertPlanLimit(
  ctx: ServiceContext,
  resource: 'items' | 'locations' | 'members',
  /**
   * Number of rows about to be added. Default 1 (matches the original
   * single-create semantics). Bulk-create flows (e.g. sized variant
   * insert) pass the batch size so the check stays a single round trip
   * and the error message reflects the real ask.
   */
  addCount: number = 1,
): Promise<void> {
  const budget = await planLimitBudget(ctx, resource);
  if (!budget.take(addCount)) throw budget.exceeded();
}
