import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { PolicyMemberService } from '@/server/services/policies';

import { NO_STORE, POLICY_ID_INVALID, policiesRateLimitedResponse } from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Acknowledgements per member per minute (a double tap and its retries fit many times over). */
const ACKS_PER_MINUTE = 30;

const bodySchema = z
  .object({
    versionId: z.string().uuid(),
    textHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

/**
 * POST /api/v1/policies/[id]/acknowledge: "I have read and agree" from the
 * phone (policy sign-off, part 8), for the caller's own account only, with the
 * `versionId` and `textHash` that came with the words it showed (GET
 * /api/v1/policies/<id>). Method 'phone'. Cookie or Bearer (withApiContext:
 * a session that still owes its second step is refused before this).
 *
 * IDEMPOTENT: a repeat (a double tap, a retry after a lost answer) writes
 * nothing and answers the first acknowledgement with `already: true`.
 *
 * Answers: 200 `{ acknowledgement }`; 400 a bad id or body (`validation_error`);
 * 401; 403 `details.reason` aal2_required (step up, then send again),
 * mfa_required (set up an authenticator first), policy_act_as_read_only (a
 * support session); 404 `policy_not_allowed` (not a current member, or no such
 * policy); 409 `details.refusal` policy_version_not_current or
 * policy_text_changed with `reload: true` (read the policy again, show the new
 * words), policy_retired, or `details.reason` could_not_check / busy
 * (retryable: nothing was saved); 429 rate limited.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withApiContext(req);
  if (!ctx) return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });

  const { id } = await params;
  const badId = invalidPathIdResponse(id, POLICY_ID_INVALID, NO_STORE);
  if (badId) return badId;

  const rl = await checkRateLimit(`policy-ack:${ctx.userId}`, ACKS_PER_MINUTE, 60_000);
  if (!rl.allowed) return policiesRateLimitedResponse(rl.resetAt);

  let body: z.infer<typeof bodySchema>;
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'validation_error', message: 'Send the version id and the text hash of the words shown.' },
        { status: 400, headers: NO_STORE },
      );
    }
    body = parsed.data;
  } catch {
    return NextResponse.json(
      { error: 'validation_error', message: 'The request body is not valid JSON.' },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const acknowledgement = await new PolicyMemberService(ctx).acknowledge({
      policyId: id,
      versionId: body.versionId,
      textHash: body.textHash,
      method: 'phone',
    });
    return NextResponse.json({ acknowledgement }, { headers: NO_STORE });
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.policies.acknowledge');
  }
}
