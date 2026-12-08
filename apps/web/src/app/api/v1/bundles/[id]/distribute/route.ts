import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { isUuid } from '@stockpilot/core';

import { apiContextGate } from '@/server/lib/api-context-gate';
import { forbiddenOrInternalResponse } from '@/server/lib/api-error-response';
import { refusalReasonDetails } from '@/server/lib/refusal-reason';
import { revalidateInventoryList } from '@/server/loaders/inventory-list';
import { BundlesService } from '@/server/services/bundles';
import { ServiceError, serviceErrorStatus } from '@/server/services/context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  quantity: z.coerce.number().positive().max(1_000_000),
  warehouseId: z.string().uuid(),
  scheduleEventId: z.string().uuid().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  allowShortage: z.boolean().optional(),
  // 0347: mobile mints this BEFORE its first attempt and sends the same value
  // from the offline outbox, so a replay after a lost response (or the
  // client's own 20 s timeout) returns the original distribution instead of
  // drawing components twice. Optional: the web modal sends none.
  idempotencyKey: z.string().uuid().optional(),
  // B162: a build whose Distribute asks which event the hand-out is for
  // sends this on every request: true for "not for an event", false
  // otherwise. Then a request that names no event and sends false is refused
  // while an open event names this kit from this warehouse. A build without
  // the field sends nothing and is answered as before.
  notForAnEvent: z.boolean().optional(),
});

/**
 * Mobile bundle distribute. Same flow as the web modal, exposed for the
 * mobile distribute screen. Requires bundles:distribute and a role of manager
 * or above (roleCanHandOutKits).
 *
 * Mobile is expected to:
 *   1. Hit BundlesService.preview() (via this endpoint shape too?
 *      actually preview is read-only — caller can compute it locally
 *      against the cached components, OR call /api/v1/bundles/[id]/preview
 *      if we add that. For now, distribute fails gracefully on shortage
 *      unless allowShortage=true was sent based on the user's confirm.)
 *   2. Call this with allowShortage matching what the user confirmed.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // First, before anything else: a context that could not be built because
  // the caller's access could not be checked answers the 503 the phone may
  // send again (server/lib/api-context-gate.ts).
  const gate = await apiContextGate(req);
  if ('response' in gate) return gate.response;
  const ctx = gate.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'invalid_id' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'validation_error' },
      { status: 400 },
    );
  }

  try {
    const svc = new BundlesService(ctx);
    const out = await svc.distribute(id, {
      quantity: parsed.data.quantity,
      warehouseId: parsed.data.warehouseId,
      scheduleEventId: parsed.data.scheduleEventId ?? null,
      notes: parsed.data.notes ?? null,
      allowShortage: parsed.data.allowShortage ?? false,
      idempotencyKey: parsed.data.idempotencyKey ?? null,
      ...(parsed.data.notForAnEvent === undefined
        ? {}
        : { notForAnEvent: parsed.data.notForAnEvent, eventChoiceRequired: true }),
    });
    revalidateInventoryList(ctx.organizationId);
    return NextResponse.json(out);
  } catch (e) {
    // A refusal: serviceErrorStatus's status for its code (401, 403, 404,
    // 400, or 409 for a conflict or a plan limit, which the outbox treats as
    // final), with only a string `details.reason`. An internal_error is not a
    // refusal: it goes below, to be reported and answered with the fixed
    // sentence (a 500 the outbox sends again).
    if (e instanceof ServiceError && e.code !== 'internal_error') {
      return NextResponse.json(
        {
          error: e.code,
          message: e.message,
          // Only a string `details.reason`, and never for an internal_error
          // (server/lib/refusal-reason.ts).
          ...refusalReasonDetails(e),
        },
        { status: serviceErrorStatus(e.code) },
      );
    }
    // The warehouse gate's refusal (assertWarehouseAccess, a ForbiddenError)
    // is a 403: the phone shows it and does not queue it. As a 500 the phone
    // queued it and the outbox sent it again every minute, each send reported
    // as an error. Access that could not be read is a 503, sent again;
    // anything else is the fixed sentence, and reported (S16).
    return forbiddenOrInternalResponse(e, 'api.v1.bundles.distribute', {
      organizationId: ctx.organizationId,
    });
  }
}
