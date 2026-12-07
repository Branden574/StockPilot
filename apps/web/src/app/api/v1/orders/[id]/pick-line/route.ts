import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { OrderRequestsService } from '@/server/services/order-requests';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Record a per-line picked quantity — the REST parity for the web DigitalPick
 * card's recordPickedLineAction (a server action, web-only). This is what makes
 * native line-by-line digital picking possible on mobile (previously the app
 * could only "mark all complete"). It reuses the SAME gated service method the
 * web uses (OrderRequestsService.recordPickedLine → partial_pick_line RPC), so
 * module/permission (items:update) + warehouse-write + status + over_pick guards
 * are all enforced server-side. It does NOT decrement stock — that happens only
 * at complete_picking (via the transition route) — so no inventory revalidation.
 *
 * Body: { lineId: uuid, quantity: number 0..10000 }
 */
const bodySchema = z.object({
  lineId: z.string().uuid(),
  // Matches the web recordPickedLineSchema. The RPC additionally caps qty at the
  // line's quantity_requested (raises over_pick → 409), so this is just an outer
  // sanity bound.
  quantity: z.coerce.number().min(0).max(10_000),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withApiContext(req);
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  // Picking a large order fires one save per line; 120/min/user comfortably
  // covers a real pick pass while stopping scripted abuse.
  const rl = await checkRateLimit(`order-pick-line:${ctx.userId}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', message: 'Too many requests — slow down.' },
      {
        status: 429,
        headers: { 'retry-after': String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))) },
      },
    );
  }

  const { id } = await params;
  // A malformed id is a 400 before anything is read with it (B63).
  const invalidId = invalidPathIdResponse(id, 'That order id is not valid.');
  if (invalidId) return invalidId;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Invalid request' },
      { status: 400 },
    );
  }

  try {
    await new OrderRequestsService(ctx).recordPickedLine(id, parsed.data.lineId, parsed.data.quantity);
    return NextResponse.json({ ok: true });
  } catch (e) {
    // A refusal keeps its status, words and details.
    // The order service answers a failed read of the caller's own warehouse
    // access as a retryable 409 conflict (details.reason 'failed',
    // retryable true), so the warehouse refusal that reaches here is a real
    // one: a 403 with the service's sentence.
    // A fault is reported and answered with the fixed sentence.
    return serviceErrorResponse(e, 'api.v1.orders.pick_line', {
      organizationId: ctx.organizationId,
    });
  }
}
