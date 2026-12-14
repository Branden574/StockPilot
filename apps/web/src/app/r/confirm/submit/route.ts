import { createHash } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';

import { clientIpFromRequest } from '@/lib/client-ip';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { publishOutboxEventForResolvedOrganization } from '@/server/lib/outbox-events';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST-only consumer for the public order-request confirmation token.
 *
 * The GET page (`/r/confirm`) renders a click-through form pointing here
 * so email security scanners — which follow GET/HEAD but never submit
 * forms — can't burn the single-use token before the human clicks (see
 * the page's doc comment for the full rationale).
 *
 * This performs exactly the confirm the old GET render used to: hash
 * the plaintext token, call `confirm_public_order_request` (migration
 * 0108) which atomically promotes pending_confirmation →
 * pending_approval and nulls the token hash. Then 303-redirect back to
 * /r/confirm to render the outcome. A plain route handler (not a server
 * action) so a deploy between the email GET and the click can't strand
 * the form on a stale action id.
 *
 * A confirm that moved the request also records its support-ticket event
 * (public_request.created, which the Zendesk connector turns into a ticket).
 * This is the one place that event is recorded: the submit route records
 * none, so a request is ticketed once it is confirmed.
 */

// Mirror the GET page's param validation.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[0-9a-f]{64}$/i;

export async function POST(request: NextRequest) {
  const { origin } = new URL(request.url);
  const form = await request.formData().catch(() => null);
  const id = (form?.get('id') as string | null) ?? null;
  const token = (form?.get('t') as string | null) ?? null;

  if (!id || !token || !UUID_RE.test(id) || !TOKEN_RE.test(token)) {
    return NextResponse.redirect(`${origin}/r/confirm?e=1`, 303);
  }

  // A per-address limit, closed: a press the limiter refuses or could not
  // count lands on the same ambiguous panel as any other miss, and the token
  // is not consumed. An address that cannot be resolved is not counted: one
  // shared bucket would let a single such visitor stop everyone else's.
  const ip = clientIpFromRequest(request);
  if (ip !== 'unknown') {
    const limit = await checkRateLimit(
      `public-order-confirm:ip:${ip}`,
      30,
      60 * 60 * 1000,
      'closed',
    );
    if (!limit.allowed) return NextResponse.redirect(`${origin}/r/confirm?e=1`, 303);
  }

  // Hash before the RPC so the plaintext only ever lives in the URL /
  // form (which the recipient already has) — the DB stores hashes only.
  const tokenHash = createHash('sha256').update(token).digest('hex');

  const admin = createAdminClient();
  const { data, error } = await admin.rpc('confirm_public_order_request', {
    p_id: id,
    p_token_hash: tokenHash,
  });
  // The organization of the order this confirm moved (the function answers
  // it), or null when it moved none.
  const organizationId = typeof data === 'string' && data !== '' ? data : null;

  // A null result covers invalid, expired, AND already-confirmed — the
  // RPC is deliberately ambiguous. A re-POST of a consumed token lands
  // on the "already used" copy of the invalid panel, never an error page.
  if (error || !organizationId) {
    return NextResponse.redirect(`${origin}/r/confirm?e=1`, 303);
  }

  // The support-ticket event, in the organization the confirm step answered,
  // never one taken from the form. Only the confirm that moved the request
  // gets here: the function moves a request once, so a second click (or two
  // at once) lands on the panel above, and the event's dedupe key
  // (public_request.created:<request id>) keeps one event per request in any
  // case. Best effort: the helper never throws, and a failed write is
  // reported (outbox.publish); the request stays confirmed.
  const payload = await confirmedRequestPayload(admin, organizationId, id);
  await publishOutboxEventForResolvedOrganization(
    { organizationId, resolvedBy: 'public_request_confirmation' },
    { topic: 'public_request.created', aggregateId: id, payload },
  );

  return NextResponse.redirect(`${origin}/r/confirm?done=${id}`, 303);
}

/**
 * The support-ticket event's payload, with the fields it has always carried:
 * the request, its requester's name and address as the request holds them,
 * and the status the confirm step set. The requester is read from the confirmed
 * request, in its organization. A read that fails is reported, and the event
 * is recorded without a requester, so the ticket still says a request came
 * in.
 */
async function confirmedRequestPayload(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  orderRequestId: string,
): Promise<Record<string, unknown>> {
  const { data: request, error } = await admin
    .from('order_requests')
    .select('requester_email, requester_name')
    .eq('organization_id', organizationId)
    .eq('id', orderRequestId)
    .maybeSingle();
  if (error) {
    void reportError(error, {
      tag: 'public.order-requests.confirm-event',
      organizationId,
      extra: { orderRequestId },
    });
  }
  const requester = (error ? null : request) as {
    requester_email: string | null;
    requester_name: string | null;
  } | null;
  return {
    orderRequestId,
    requesterEmail: requester?.requester_email ?? undefined,
    requesterName: requester?.requester_name ?? undefined,
    status: 'pending_approval',
  };
}
