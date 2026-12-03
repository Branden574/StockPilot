import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { withApiContext } from '@/lib/auth/api-context';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { DeliveryTrackingService } from '@/server/services/delivery-tracking';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  orderId: z.string().uuid(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  heading: z.number().min(0).max(360).optional(),
  accuracy: z.number().nonnegative().optional(),
});

// Driver location ping. Bearer-auth'd; reuses the web service's gates
// (live_tracking module + assigned-driver + in_transit). No app posts here
// today: the web shares a location through its server action
// (actions/delivery-tracking.ts), and the phone has no location sharing yet.
export async function POST(req: NextRequest) {
  try {
    const ctx = await withApiContext(req);
    if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

    const json = await req.json().catch(() => null);
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Invalid input' },
        { status: 400 },
      );
    }

    const { orderId, ...point } = parsed.data;
    const svc = new DeliveryTrackingService(ctx);
    await svc.shareLocation(orderId, point);
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.delivery.location');
  }
}
