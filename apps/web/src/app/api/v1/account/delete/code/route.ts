import { NextResponse, type NextRequest } from 'next/server';

import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { reportError } from '@/lib/error-reporter';
import {
  accountContextWithoutMembership,
  withApiContext,
  type ApiAccountContext,
} from '@/lib/auth/api-context';
import { createAdminClient } from '@/lib/supabase/admin';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import {
  ACCOUNT_DELETE_CODE_NOT_OFFERED_COPY,
  ACCOUNT_DELETE_CODE_SEND_FAILED_COPY,
  ACCOUNT_DELETE_CODE_SEND_PAUSED_COPY,
  ACCOUNT_DELETE_CODE_SENT_COPY,
  sendDeletionCode,
} from '@/server/lib/account-deletion-credential';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';

/**
 * POST /api/v1/account/delete/code: the phone's twin of the web's
 * requestAccountDeletionCodeAction. Emails a six-digit code that confirms
 * deleting the caller's own account, to the account's current sign-in
 * address, for an account with no authenticator
 * (server/lib/account-deletion-credential).
 *
 *   body: none
 *   200: { ok: true, challenge, expiresAt, message } // send challenge + code to /api/v1/account/delete
 *   401: { error: "unauthenticated" }
 *   409: { error: "not_offered", message }   // the account has an authenticator: its code confirms
 *   429: { error: "rate_limited", message }  // 5 codes per 15 minutes per account
 *   503: { error: "send_failed", message }   // nothing was sent: try again, or use the password
 *
 * `expiresAt` is whole UTC seconds. The challenge holds no code; the code is
 * only in the email.
 *
 * An account with no accepted membership is served too, as by the delete
 * route (B157, accountContextWithoutMembership); the web's code action asks
 * for the session only. When the check that the account has no membership
 * cannot answer, nothing is sent and the answer is the retryable 503
 * send_failed.
 */
export async function POST(req: NextRequest) {
  let ctx: ApiAccountContext | null = await withApiContext(req);
  if (!ctx) {
    try {
      ctx = await accountContextWithoutMembership(req);
    } catch (e) {
      if (!(e instanceof MembershipUnavailableError)) throw e;
      // Nothing was sent: try again.
      void reportError(e, {
        tag: 'account.delete.code.membership_check',
        level: 'warning',
        extra: { source: 'mobile' },
      });
      return NextResponse.json(
        { error: 'send_failed', message: ACCOUNT_DELETE_CODE_SEND_FAILED_COPY },
        { status: 503 },
      );
    }
  }
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  try {
    const sent = await sendDeletionCode({ admin: createAdminClient(), userId: ctx.userId });
    if (sent.ok) {
      return NextResponse.json({
        ok: true,
        challenge: sent.challenge,
        expiresAt: sent.expiresAt,
        message: ACCOUNT_DELETE_CODE_SENT_COPY,
      });
    }
    switch (sent.kind) {
      case 'not_offered':
        return NextResponse.json(
          { error: 'not_offered', message: ACCOUNT_DELETE_CODE_NOT_OFFERED_COPY },
          { status: 409 },
        );
      case 'rate_limited':
        return NextResponse.json(
          { error: 'rate_limited', message: ACCOUNT_DELETE_CODE_SEND_PAUSED_COPY },
          { status: 429 },
        );
      case 'gone':
        return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
      default:
        return NextResponse.json(
          { error: 'send_failed', message: ACCOUNT_DELETE_CODE_SEND_FAILED_COPY },
          { status: 503 },
        );
    }
  } catch (e) {
    return internalErrorResponse(e, 'api.v1.account.delete.code', {
      organizationId: ctx.organizationId,
    });
  }
}
