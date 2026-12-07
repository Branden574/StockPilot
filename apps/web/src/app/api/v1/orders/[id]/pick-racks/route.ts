import { NextResponse, type NextRequest } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { OrderRequestsService } from '@/server/services/order-requests';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The racks for a pick (0495): per order line, the places in the order's
 * warehouse holding the line's item, in the order the automatic draw takes
 * them (the suggested one first), with what each holds and what the automatic
 * draw takes ahead of it (core suggestedPickRacks turns that into the
 * suggested split). Only the items and holdings the caller may see. The REST
 * parity for the web pick screen; the choice goes back with the transition
 * route's complete_picking as `racks`.
 *
 * Answer: { racks: PickRackOption[] } (core), ordered by line, then draw order.
 * 400 bad id, 401 signed out, 403 module off or no access to the order's
 * warehouse, 404 an order the caller cannot open.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  const { id } = await params;
  // A malformed id is a 400 before anything is read with it (B63).
  const invalidId = invalidPathIdResponse(id, 'That order id is not valid.');
  if (invalidId) return invalidId;
  try {
    const racks = await new OrderRequestsService(ctx).pickRackOptions(id);
    return NextResponse.json({ racks });
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.orders.pick_racks', {
      organizationId: ctx.organizationId,
    });
  }
}
