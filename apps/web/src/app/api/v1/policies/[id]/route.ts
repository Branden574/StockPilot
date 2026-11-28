import { NextResponse, type NextRequest } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { PolicyMemberService } from '@/server/services/policies';

import { NO_STORE, POLICY_ID_INVALID, policiesCouldNotCheckResponse, textJson } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/policies/[id]?version=<n>: one published version's words and
 * the caller's state (policy sign-off, part 8). Without `version`: the current
 * version (for a retired policy, the version the caller agreed to). With it:
 * a version the caller acknowledged (what they agreed to, after a correction).
 *
 * The words are RAW (`title`, `body`, exactly as stored) with `textHash` and
 * `format: 'policy-text-1'`: the phone renders them through core's
 * parsePolicyText only (text nodes; never HTML or a link made from the text),
 * and sends this `textHash` back with "I have read and agree".
 *
 * Answers: 200 `{ organizationId, policy }`; 400 an id or version that is not
 * valid; 401; 403 `mfa_required` (set-up owed); 404 not found or not the
 * caller's to read (another organization, a draft, a version they did not
 * acknowledge: one answer for all); 503 `check_failed` (retryable).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });

  const { id } = await params;
  const badId = invalidPathIdResponse(id, POLICY_ID_INVALID, NO_STORE);
  if (badId) return badId;
  const rawVersion = req.nextUrl.searchParams.get('version');
  if (rawVersion !== null && !/^[1-9][0-9]{0,5}$/.test(rawVersion)) {
    return NextResponse.json(
      { error: 'validation_error', message: 'That version is not valid.' },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const svc = new PolicyMemberService(ctx);
    const [text, list] = await Promise.all([
      svc.text(id, rawVersion === null ? null : Number(rawVersion)),
      svc.list(),
    ]);
    if (text.state !== 'ok') return policiesCouldNotCheckResponse();
    const row = list.state === 'ok' ? (list.value.find((r) => r.policyId === id) ?? null) : null;
    return NextResponse.json(
      { organizationId: ctx.organizationId, policy: textJson(text.value, row) },
      { headers: NO_STORE },
    );
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.policies.get');
  }
}
