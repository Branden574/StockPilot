import { NextResponse, type NextRequest } from 'next/server';

import { withApiContext } from '@/lib/auth/api-context';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { ShippingService } from '@/server/services/shipping';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Stuck-shipment recovery endpoint. Thin wrapper over
 * ShippingService.reconcilePurchasing — reconciles a row stranded in
 * 'purchasing' (a crash/timeout between the buy claim and the finalize) against
 * EasyPost: if the carrier shows a purchased label it finalizes the row to
 * 'purchased'; otherwise it resets the row to 'draft' so the order can be
 * re-bought. Without this, the 0150 partial unique index permanently blocks
 * every future buy for the order.
 *
 * The service gates on `shipping` enabled + `shipping:manage` (owner/admin only)
 * and NEVER re-buys — it only reads the EasyPost shipment and copies an
 * already-charged label or reopens a row that definitively never got one. Maps
 * ServiceError codes to HTTP via the shared `serviceErrorStatus` mapper.
 *
 * Returns { shipment } — the reconciled row, or null when the stranded row was
 * reset to 'draft' (no completed purchase to surface).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withApiContext(req);
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  const { id } = await params;
  // A malformed id is a 400 before anything is read with it (B63).
  const invalidId = invalidPathIdResponse(id, 'That order id is not valid.');
  if (invalidId) return invalidId;

  try {
    const shipment = await ShippingService.forApiContext(ctx).reconcilePurchasing(id);
    return NextResponse.json({ shipment });
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.orders.shipping.reconcile');
  }
}
