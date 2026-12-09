import 'server-only';

import { NextResponse } from 'next/server';

import { SESSION_REVOKED_REASON_DISABLED } from '@stockpilot/core';

import { apiRefusalOf } from '@/lib/auth/api-refusal';
import {
  PAGE_ORGANIZATION_CHANGED_COPY,
  PAGE_ORGANIZATION_CHANGED_REASON,
} from '@/lib/page-organization/header';
import { policyUnreadBody } from '@/server/lib/api-read-context';

/**
 * The machine field on the 401 of a disabled account: `reason:
 * 'account_disabled'`, the same word the session revocation broadcast uses for
 * the same event (core SESSION_REVOKED_REASON_DISABLED).
 */
export const ACCOUNT_DISABLED_REFUSAL_REASON = SESSION_REVOKED_REASON_DISABLED;

/**
 * A route's answer when withApiContext (or a gate over it) gave no context.
 * The route passes the request it handed withApiContext and the body and
 * headers of the 401 it has always answered; what comes back depends on the
 * mark withApiContext left on that request (lib/auth/api-refusal.ts):
 *
 *   - no mark: exactly that 401, the same body and headers as before;
 *   - `account_disabled` (the auth server verified the identity and its
 *     account is disabled): that 401 with `reason: 'account_disabled'` added
 *     to the body. A text or empty body stays as it is;
 *   - `auth_unavailable` (the auth server gave no verdict on a token that may
 *     be good): 503 `check_failed`, core's CONTEXT_UNAVAILABLE_COPY, `details:
 *     { reason: 'context_unavailable', retryable: true }`, Retry-After 5, not
 *     stored. The read gate's could-not-check answer (policyUnreadBody). It
 *     carries no "nothing was written" flag: only the API context gate sends
 *     that (server/lib/api-context-gate.ts), for the routes guarded to call it
 *     first, and it answers this case itself;
 *   - `organization_changed` (the call came from a dashboard page drawn for
 *     another organization than the one it resolved to,
 *     lib/page-organization/header.ts): 409 `conflict` with the fixed
 *     sentence and `details: { reason: 'organization_changed' }`, the body a
 *     route gives a ServiceError of that code, not stored. Whatever the route
 *     would have sent (a text body included): the caller is signed in, so the
 *     401 would be untrue. Nothing was read or written for it. When the
 *     browser itself loaded the address (a download link or a print page the
 *     page opened, Sec-Fetch-Mode: navigate), the same 409 carries the
 *     sentence alone as plain text, since the browser shows it as it is.
 *
 * Every route that answers a null context with a 401 does it through here
 * (src/test/api-signed-out.guard.test.ts), so a new route cannot hide either
 * answer behind its own 401.
 */
export function signedOutAnswer(
  req: Request | undefined,
  body: Record<string, unknown> | string | null,
  headers?: HeadersInit,
): NextResponse {
  const cause = apiRefusalOf(req);
  if (cause === 'auth_unavailable') {
    return NextResponse.json(policyUnreadBody(), {
      status: 503,
      headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' },
    });
  }
  if (cause === 'organization_changed') {
    // A link or a window the page opened (a report file, a print page): the
    // browser shows this answer itself, in place of the file. The sentence
    // alone, as text, so the person reads it and not a body of fields.
    if (req?.headers.get('sec-fetch-mode') === 'navigate') {
      return new NextResponse(PAGE_ORGANIZATION_CHANGED_COPY, {
        status: 409,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'private, no-store',
        },
      });
    }
    return NextResponse.json(
      {
        error: 'conflict',
        message: PAGE_ORGANIZATION_CHANGED_COPY,
        details: { reason: PAGE_ORGANIZATION_CHANGED_REASON },
      },
      { status: 409, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
  if (body === null || typeof body === 'string') {
    return new NextResponse(body, { status: 401, headers });
  }
  return NextResponse.json(
    cause === 'account_disabled' ? { ...body, reason: ACCOUNT_DISABLED_REFUSAL_REASON } : body,
    { status: 401, headers },
  );
}
