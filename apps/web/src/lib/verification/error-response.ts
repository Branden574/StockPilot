import { NextResponse } from 'next/server';

import { VERIFICATION_SESSION_ENDED_COPY, VERIFICATION_UNAVAILABLE_COPY } from '@stockpilot/core';

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { rethrowControlFlow } from '@/lib/control-flow';
import { reportError } from '@/lib/error-reporter';
import { ServiceError, serviceErrorStatus } from '@/server/services/context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * The verification routes' one error shape: `{ error: <code>, message,
 * details? }` (the phone shows `message`), never cached.
 *
 * A refusal the service authored (403 without items:read or at the MFA
 * step-up, 404 for an item or location the reader cannot see, 400 for a bad
 * id) keeps its own words and `details` (the phone branches on
 * details.reason, e.g. aal2_required). ANY other failure is a read that did
 * not complete, and says exactly that: 500 with "Couldn't load verification".
 * It is never answered as an empty summary, which the phone would render as
 * "No physical count on record." Raw database text never leaves the server.
 *
 * `ctx` names the organization for the report. A route whose failure was the
 * read of the caller itself has none to name and passes an empty object.
 *
 * Next.js control flow (redirect(), notFound()) is thrown again first, for
 * Next to answer (lib/control-flow.ts). A read of the caller that did not
 * answer (the three classes withApiContext throws) is reported as a warning,
 * as internalErrorResponse reports it: the failed read is not the route's
 * fault. The answer is the same 500 either way.
 */
export function verificationErrorResponse(
  e: unknown,
  tag: string,
  ctx: { organizationId?: string | null },
): NextResponse {
  rethrowControlFlow(e);
  if (e instanceof ServiceError && e.code !== 'internal_error') {
    return NextResponse.json(
      { error: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) },
      { status: serviceErrorStatus(e.code), headers: NO_STORE },
    );
  }
  const couldNotCheck =
    e instanceof PermissionsUnavailableError ||
    e instanceof AccountStatusUnavailableError ||
    e instanceof MembershipUnavailableError;
  void reportError(e, {
    tag,
    organizationId: ctx.organizationId,
    ...(couldNotCheck ? { level: 'warning' as const } : {}),
  });
  return NextResponse.json(
    { error: 'internal_error', message: VERIFICATION_UNAVAILABLE_COPY },
    { status: 500, headers: NO_STORE },
  );
}

/** No session: 401 in the same shape, with the words the phone shows for it
 *  (core VERIFICATION_SESSION_ENDED_COPY). */
export function verificationUnauthenticatedResponse(req: Request): NextResponse {
  return signedOutAnswer(
    req,
    { error: 'unauthenticated', message: VERIFICATION_SESSION_ENDED_COPY },
    NO_STORE,
  );
}
