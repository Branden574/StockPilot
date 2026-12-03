import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { withApiContext } from '@/lib/auth/api-context';
import { bearerTokenFrom } from '@/lib/auth/cross-site-request';
import { checkRateLimit } from '@/lib/rate-limit';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { PolicyMemberService } from '@/server/services/policies';

import { NO_STORE, POLICY_ID_INVALID, policiesErrorResponse, policiesRateLimitedResponse } from '../../http';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Acknowledgements per member per minute (a double tap and its retries fit many times over). */
const ACKS_PER_MINUTE = 30;

const bodySchema = z
  .object({
    versionId: z.string().uuid(),
    textHash: z.string().regex(/^[0-9a-f]{64}$/),
    /** The phone's own result of core's policyCannotShowEveryCharacter on the words it drew. */
    cannotShowEveryCharacter: z.boolean().optional(),
  })
  .strict();

/**
 * POST /api/v1/policies/[id]/acknowledge: "I have read and agree" from the
 * phone (policy sign-off, part 8), for the caller's own account only, with the
 * `versionId` and `textHash` that came with the words it showed (GET
 * /api/v1/policies/<id>). Cookie or Bearer (withApiContext: a session that
 * still owes its second step is refused before this).
 *
 * THE METHOD RECORDED IS THE KIND OF SESSION THIS SERVER SAW (review 8-web
 * S1), never a value the client sends: withApiContext takes its Bearer path
 * exactly when bearerTokenFrom(req) finds a token (the phone app's sign-in),
 * and its cookie path otherwise (a browser). A Bearer session is recorded
 * 'phone' and must send `cannotShowEveryCharacter`, its own check of the words
 * it drew, as false (missing: 400; true: 409 cannot_show_all; the service
 * holds the same rule). A cookie session is recorded 'web' and gets the
 * website's own rule: words this server's reader cannot show whole are
 * refused (409 cannot_show_all). The method is the app's word, not an
 * attested device: a member can only ever record their own acknowledgement.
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
  if (!ctx) return signedOutAnswer(req, { error: 'unauthorized' }, NO_STORE);
  // The same test withApiContext made to choose its path (see above).
  const viaPhone = bearerTokenFrom(req) !== null;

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
    if (viaPhone && parsed.data.cannotShowEveryCharacter === undefined) {
      return NextResponse.json(
        {
          error: 'validation_error',
          message: 'Send whether this device can show every character of the policy (cannotShowEveryCharacter).',
        },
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
      method: viaPhone ? 'phone' : 'web',
      deviceCannotShowEveryCharacter: body.cannotShowEveryCharacter,
    });
    return NextResponse.json({ acknowledgement }, { headers: NO_STORE });
  } catch (e) {
    return policiesErrorResponse(e, 'api.v1.policies.acknowledge');
  }
}
