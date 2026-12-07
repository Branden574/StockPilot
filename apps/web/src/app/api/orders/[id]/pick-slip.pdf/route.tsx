import { NextResponse, type NextRequest } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { closedOrderSlipAnswer } from '@/lib/orders/slip-availability';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { reportError } from '@/lib/error-reporter';
import { getCachedOrgTimezone } from '@/lib/dashboard/cached-org';
import { prefetchImagesAsDataUris } from '@/lib/pdf/image-prefetch';
import { renderPickSlipPdf } from '@/lib/pdf/pick-slip';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { ItemImagesService } from '@/server/services/item-images';
import { OrderRequestsService } from '@/server/services/order-requests';
import { ServiceError, serviceErrorStatus } from '@/server/services/context';
import { fetchRackHoldingsByItem } from '@/server/services/rack-holdings';
import { signedOutAnswer } from '@/server/lib/api-signed-out';
import { pickRackHoldingsByItem } from '@stockpilot/core';

// @react-pdf/renderer needs Node APIs (Buffer, fs-style streams) — Edge
// runtime is a non-starter. `force-dynamic` keeps Vercel from trying to
// pre-render the route at build time.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  // API routes bypass the (dashboard) middleware that powers
  // requireOrgContext() — using withApiContext here means the auth
  // failure path returns a clean 401 instead of throwing NEXT_REDIRECT
  // (which the try/catch below would mis-classify as internal_error).
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  // A malformed id is a 400 before anything is read or spent (B63).
  const invalidId = invalidPathIdResponse(id, 'That order id is not valid.');
  if (invalidId) return invalidId;
  try {
    const svc = new OrderRequestsService(ctx);
    const detail = await svc.get(id);
    // A closed or backordered order says why its slip is unavailable, never
    // "Generate ... first", which nobody could do (L132).
    const closed = closedOrderSlipAnswer(detail.request.status);
    if (closed) return NextResponse.json(closed, { status: 409 });
    if (
      detail.request.status !== 'pick_slip_generated' &&
      detail.request.status !== 'picking_in_progress' &&
      detail.request.status !== 'picking_complete'
    ) {
      return NextResponse.json(
        { error: 'not_yet_generated', message: 'Generate the pick slip first.' },
        { status: 400 },
      );
    }
    // The export budget is spent only on an order the caller can open, in a
    // state that has this slip (a refused caller must not spend the shared
    // budget or trip the export abuse alert).
    const limited = await exportRateLimited(req, ctx.userId, ctx.organizationId);
    if (limited) return limited;

    // PDF image pipeline (the version that actually works):
    //   1. primaryImagesForServerDecoding — PLAIN signed URLs of the stored
    //      ~200px thumbnail. No Supabase image transform: step 2 converts WebP
    //      to JPEG locally, and each distinct photo transformed is billed.
    //   2. prefetchImagesAsDataUris — pre-fetches each URL server-side
    //      and converts to a base64 data URI
    //
    // @react-pdf/renderer fetches `<Image src>` synchronously at render
    // time and is unreliable with arbitrary URLs in a serverless
    // function (timeouts, missing Node fetch globals, etc.). Pre-
    // resolving to data URIs side-steps all of that — the bytes are
    // already in memory by the time the Document tree starts rendering.
    // Both the inventory-snapshot and reports/* PDFs already use this
    // pattern; we were skipping it here. Two cache layers (signed URL
    // 25d + data URI 25d) mean warm renders are near-instant.
    const itemIds = detail.lines
      .map((l) => l.item?.id)
      .filter((x): x is string => typeof x === 'string');
    if (detail.lines.length >= 100) {
      // eslint-disable-next-line no-console
      console.warn(
        '[pick-slip] large order',
        JSON.stringify({
          tag: 'pdf.large_order',
          orderId: detail.request.id,
          lineCount: detail.lines.length,
          imageCount: itemIds.length,
          organizationId: ctx.organizationId,
        }),
      );
    }
    const imagesSvc = new ItemImagesService(ctx);
    const urlByItem = await imagesSvc.primaryImagesForServerDecoding(itemIds, 200);
    const dataUriByItem = await prefetchImagesAsDataUris(urlByItem.entries(), {
      signal: req.signal,
    });
    const imageUrlByItemId = new Map<string, string>();
    for (const [itemId, dataUri] of dataUriByItem) {
      if (dataUri) imageUrlByItemId.set(itemId, dataUri);
    }

    // Rack/crate HOLDINGS for every line item, scoped to THIS order's
    // warehouse — mirrors how stock_reservations already scope to
    // request.warehouse_id, so a pick slip for warehouse X only ever
    // lists holdings physically in X. Split items (>1 holding) get the
    // full breakdown in the LOCATION column instead of a single
    // (possibly stale/misleading) bin_location label — see locationFor
    // in lib/pdf/pick-slip.tsx.
    //
    // Draw order (0495): a split item's racks are listed in the order the pick
    // takes them (pick_rack_options, the pick screen's read), so the picker
    // walks to the first rack first. Racks and crates only, as before. If that
    // read fails the slip keeps the name order from the plain holdings read.
    const drawOrder = await (async () => svc.pickRackOptions(id))().catch((e: unknown) => {
      if (!(e instanceof ServiceError) || e.code === 'internal_error') {
        void reportError(e, { tag: 'pdf.pick_slip_draw_order', level: 'warning' });
      }
      return null;
    });
    const rackHoldingsByItemId = drawOrder
      ? pickRackHoldingsByItem(drawOrder)
      : await fetchRackHoldingsByItem(ctx, itemIds, detail.request.warehouse_id);

    const orgTimezone = await getCachedOrgTimezone(ctx.organizationId);
    const pdf = await renderPickSlipPdf(detail, {
      imageUrlByItemId,
      orgTimezone,
      rackHoldingsByItemId,
    });
    const body = new Uint8Array(pdf.byteLength);
    body.set(pdf);
    return new NextResponse(body, {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `inline; filename="pick-slip-${detail.request.id.slice(0, 8)}.pdf"`,
      },
    });
  } catch (e) {
    // A ServiceError keeps its real status (an order the caller cannot open
    // is 404, the orders module off is 403); it used to be a 500 carrying the
    // raw message. Anything else is reported and answered generically.
    if (e instanceof ServiceError) {
      if (e.code === 'internal_error') {
        void reportError(e, { tag: 'pdf.pick_slip', extra: { detail: e.internalDetail ?? null } });
      }
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: serviceErrorStatus(e.code) },
      );
    }
    void reportError(e, { tag: 'pdf.pick_slip' });
    return NextResponse.json(
      { error: 'internal_error', message: 'The PDF could not be made. Please try again.' },
      { status: 500 },
    );
  }
}
