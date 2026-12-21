import 'server-only';

import { NextResponse } from 'next/server';

import { contextUnavailableBody, type ModuleId } from '@stockpilot/core';

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { withApiContext } from '@/lib/auth/api-context';
import { apiRefusalOf } from '@/lib/auth/api-refusal';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { mfaPolicyWasUnread } from '@/lib/auth/mfa-policy';
import { moduleStateUnreadable } from '@/lib/modules/module-state';
import type { ServiceContext } from '@/server/services/context';

/**
 * withApiContext for a route the phone may send again after a refusal that
 * came BEFORE ANY WRITE (docket S26).
 *
 * THE PROBLEM. When get_request_context() gives no usable answer,
 * withApiContext falls back to separate reads. When one of those cannot read
 * the caller's account status (AccountStatusUnavailableError, anyone), the
 * membership that decides the caller's organization
 * (MembershipUnavailableError, S90) or a non-owner's permission overrides
 * (PermissionsUnavailableError, S19), it refuses the request by throwing,
 * before the route has done anything. That throw escaped as the framework's
 * bare 500, and the phone reads every 5xx on these routes as "may or may not
 * have been saved", because none of them takes an idempotency key and a
 * gateway 5xx can arrive after a commit: online it
 * said "Adjustment not confirmed" and labelled the on-hand for up to 90 s, and
 * a queued adjustment was parked in Unsent work and never sent again.
 *
 * THE ANSWER. Exactly those three refusals, matched by class, become a 503 with
 * core's contextUnavailableBody() (`check_failed`, details.reason
 * `context_unavailable`, retryable and nothingWritten), Retry-After 5 and no
 * caching. The phone reads it through core's isRefusedBeforeAnyWrite only: it
 * says nothing was saved, and a queued adjustment stays queued.
 *
 * WHY IT IS TRUE. withApiContext writes none of the request's work (its value
 * imports are pinned and read for writes, and it is run against a recording
 * client: lib/auth/api-context.read-only.guard.test.ts), and every route that
 * uses this gate calls it as its first statement (guarded in
 * api-context-gate.test.ts, which also keeps this the only place that builds
 * the body). The marker follows this step, not the error classes: the same
 * classes thrown later, by a service, may follow a write and stay that route's
 * 500.
 *
 * THE AUTH SERVER COULD NOT BE ASKED. When withApiContext returns null because
 * the auth server gave no verdict on a token that may be good (it marks the
 * request `auth_unavailable`: lib/auth/api-refusal.ts), the gate answers the
 * same marker instead of the route's 401. That refusal also comes before any
 * work: the identity check is withApiContext's first read. A phone keeps its
 * queued change and sends it again, where a 401 would tell it the session is
 * no longer accepted. Routes outside the gate answer the same case through
 * signedOutAnswer (server/lib/api-signed-out.ts) with the read gate's
 * could-not-check 503, which carries no marker.
 *
 * Anything else withApiContext throws is thrown again unchanged: an unknown
 * throw is a bug that must stay loud, and Next.js control flow stays Next's
 * (recurring pattern #23). Nothing is reported here: the loaders already
 * report two of the failures (`auth.permissions.read`,
 * `auth.account-status.read`), the membership choice logs one line naming
 * the read that did not answer (lib/auth/api-context.ts pickActiveMembership),
 * and a policy that was not read is reported where the context is marked
 * (`auth.mfa_policy.unread`, at most once per cause per ten minutes per
 * server).
 *
 * THE MODULES THE ROUTE NEEDS (docket S81). `opts.modules` names the
 * optional modules the route refuses without. When withApiContext could not
 * read the organization's module state, it holds the state as unknown
 * (lib/modules/module-state.ts) instead of as "off", and a module named here
 * whose state is unknown gets the same marker, from here, before the route
 * does anything: without it the service's module check would refuse later,
 * inside the route's own catch, as a 5xx the phone reads as "not confirmed".
 * A module that is really off is not refused here: the route answers it as it
 * always has (403 `module_disabled`). A route that names no module is never
 * refused for the module state, so the stock adjustment, which reads none,
 * does not fail more often.
 *
 * A POLICY THAT COULD NOT BE READ. When withApiContext could not read the
 * organization's authenticator policy, it holds the member to the strictest
 * one and marks the context (lib/auth/mfa-policy.ts). A write (any method
 * but GET and HEAD) from a member in that state with no verified
 * authenticator gets the gate's retryable answer, before the route does
 * anything: nothing was written, send it again. A member whose policy was
 * read keeps the route's own answer, and so does a member with a verified
 * authenticator.
 *
 * Shape as returnsContext (app/api/v1/returns/http.ts): `{ response }` to
 * answer at once, or `{ ctx }`, where a null ctx is the route's own 401.
 * Registered in GATE_MODULES (test/route-write-handlers.ts), so the cookie
 * write guard reads it as a gate and checks it hands withApiContext its own
 * request.
 */
export async function apiContextGate(
  req: Request,
  opts?: { modules?: readonly ModuleId[] },
): Promise<{ ctx: ServiceContext | null } | { response: NextResponse }> {
  let ctx: ServiceContext | null;
  try {
    ctx = await withApiContext(req);
  } catch (e) {
    if (
      e instanceof PermissionsUnavailableError ||
      e instanceof AccountStatusUnavailableError ||
      e instanceof MembershipUnavailableError
    ) {
      return refusedBeforeAnyWork(e.name);
    }
    throw e;
  }
  if (!ctx && apiRefusalOf(req) === 'auth_unavailable') {
    return refusedBeforeAnyWork('AuthCheckUnavailable');
  }
  if (ctx && opts?.modules?.some((id) => moduleStateUnreadable(ctx.enabledModules, id))) {
    return refusedBeforeAnyWork('ModulesUnavailableError');
  }
  if (ctx && policyUnreadForWrite(req, ctx)) {
    return refusedBeforeAnyWork('MfaPolicyUnread');
  }
  return { ctx };
}

/**
 * A write by a member the context holds to the strictest policy because the
 * organization's policy could not be read, and who has no verified
 * authenticator: the labels the service gate refuses as set-up owed
 * (mfaGateError, server/services/context.ts), on the object withApiContext
 * marked.
 */
function policyUnreadForWrite(req: Request, ctx: ServiceContext): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return false;
  return (
    mfaPolicyWasUnread(ctx) &&
    ctx.mfaRequired === true &&
    ctx.mfaSatisfied !== true &&
    ctx.mfaEnrolled !== true
  );
}

/**
 * The marker for a keyed stock adjustment the database cannot run yet (F11-4):
 * the route has found, before anything was written, that adjust_stock_once is
 * not in the database (a web build ahead of migration 0630). Nothing was
 * written and the request is NEVER written unkeyed, so the phone may send it
 * again. The only other place that builds the marker; the class name only is
 * logged.
 */
export function refusedBeforeAnyWriteAnswer(className: string): NextResponse {
  return refusedBeforeAnyWork(className).response;
}

/** The marker, and one log line that names the class and never a message. */
function refusedBeforeAnyWork(className: string): { response: NextResponse } {
  // The class only. The read behind it has logged its own line already: a
  // loader that threw or a module set that could not be read where the read
  // was made, and a policy that was not read where the context was marked
  // (lib/auth/api-context.ts).
  console.warn(
    '[api-context-gate] access could not be checked, refused before any work:',
    className,
  );
  return {
    response: NextResponse.json(contextUnavailableBody(), {
      status: 503,
      headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' },
    }),
  };
}
