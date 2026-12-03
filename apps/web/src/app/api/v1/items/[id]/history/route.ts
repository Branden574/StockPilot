import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { apiReadContext } from '@/server/lib/api-read-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { InventoryService } from '@/server/services/inventory';

import { can } from '@stockpilot/core';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Stock-movement HISTORY for one item, for mobile (Bearer auth).
 *
 * Calls the SAME InventoryService.itemMovementHistory() the web staging dialog
 * calls rather than re-querying. The 2026-07-22 incident was two surfaces
 * disagreeing about where staged stock came from; a second query here would
 * reintroduce exactly that drift. Rows go over the wire verbatim and the app
 * renders them through the shared @stockpilot/core formatter, so the phone
 * reads the same words as the browser — including the raw ISO timestamps,
 * which each surface formats in the VIEWER's timezone.
 *
 * Read-only.
 */
const querySchema = z.object({
  // Page size. The service clamps to 2000; validated here so a nonsense value
  // is a 400 rather than being silently coerced.
  limit: z.coerce.number().int().min(1).max(2000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const read = await apiReadContext(req);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

    // Route-level gate matching the web page: RLS alone would return an empty
    // history rather than refuse, which reads as "nothing ever happened"
    // instead of "not allowed".
    if (!can(ctx, 'items:read')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const rl = await checkRateLimit(`item-history:${ctx.userId}`, 60, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAt: rl.resetAt },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) },
        },
      );
    }

    const { id } = await params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json(
        { error: 'validation_error', message: 'Invalid item id' },
        { status: 400 },
      );
    }

    const url = new URL(req.url);
    const parsed = querySchema.safeParse({
      limit: url.searchParams.get('limit') ?? undefined,
      offset: url.searchParams.get('offset') ?? undefined,
    });
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Invalid query' },
        { status: 400 },
      );
    }

    const svc = new InventoryService(ctx);
    const page = await svc.itemMovementHistory({
      itemId: id,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });

    return NextResponse.json(page, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    // A refusal keeps its status and words; a fault is reported and answered
    // with the fixed sentence. itemMovementHistory refuses an item outside the
    // caller's warehouses (403), and, when the caller's own access could not
    // be read, says so with the access-unreadable mark: the retryable 503.
    return serviceErrorResponse(e, 'api.v1.items.history');
  }
}
