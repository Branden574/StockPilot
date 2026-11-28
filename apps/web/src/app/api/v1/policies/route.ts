import { NextResponse } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { PolicyMemberService } from '@/server/services/policies';

import { listEntryJson, NO_STORE, policiesCouldNotCheckResponse } from './http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/policies: the published policies of the caller's active
 * organization that apply to them, owed first, with their own state (policy
 * sign-off, part 8). Cookie or Bearer; every member; the database decides what
 * each may see (org_policies_for_member). The website's banner reads it too.
 *
 * Answers: 200 `{ organizationId, owedCount, policies: [...] }` (no version id
 * and no text hash: read one policy to acknowledge it); 401 signed out; 403
 * `mfa_required` for a member who must set up an authenticator first; 503
 * `check_failed` (retryable) when the list could not be checked, never an
 * empty list.
 */
export async function GET(req: Request): Promise<Response> {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });

  try {
    const list = await new PolicyMemberService(ctx).list();
    if (list.state !== 'ok') return policiesCouldNotCheckResponse();
    return NextResponse.json(
      {
        organizationId: ctx.organizationId,
        owedCount: list.value.filter((r) => r.owed).length,
        policies: list.value.map(listEntryJson),
      },
      { headers: NO_STORE },
    );
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.policies.list');
  }
}
