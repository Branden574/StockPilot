import { NextResponse, type NextRequest } from 'next/server';
import { Readable } from 'node:stream';

import { can } from '@stockpilot/core';

import { apiReadContext } from '@/server/lib/api-read-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { contentDispositionHeader } from '@/lib/exports/filename';
import { reportError } from '@/lib/error-reporter';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { renderPurchaseOrderPdf } from '@/server/lib/purchase-order-pdf';
import { audit } from '@/server/services/audit';
import { ServiceError, serviceErrorStatus } from '@/server/services/context';
import { PurchaseOrdersService } from '@/server/services/purchase-orders';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

// @react-pdf/renderer needs Node APIs (Buffer, fs-style streams) — Edge runtime
// is a non-starter and dynamic = force-dynamic prevents Vercel from trying to
// pre-render the route at build time.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    // Pass `req` so bearer-token (mobile) callers authenticate the same way
    // as cookie sessions — /api/* bypasses middleware so this is the only
    // place auth is resolved.
    const read = await apiReadContext(req);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) {
      return signedOutAnswer(req, { error: 'unauthenticated' });
    }
    // A malformed id is a 400 before anything is read or spent (B63).
    const invalidId = invalidPathIdResponse(id, 'That purchase order id is not valid.');
    if (invalidId) return invalidId;
    // Route-level permission gate — defense in depth on top of the
    // service-layer check in `PurchaseOrdersService.get()`. We don't want
    // a permission regression here to let unauthorized users stream a
    // signed PO out of the org.
    if (!can(ctx, 'purchase_orders:read')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    // The export budget is spent only once the caller may have this export
    // (a refused caller must not spend it or trip the abuse alert).
    const limited = await exportRateLimited(req, ctx.userId, ctx.organizationId);
    if (limited) return limited;

    const loaded = await new PurchaseOrdersService(ctx).get(id);
    // The shared builder: the attachments zip renders the same document.
    const stream = await renderPurchaseOrderPdf(ctx, id, loaded);

    // Await the audit log BEFORE returning the streamed response. On Vercel
    // serverless, the function execution can complete the moment the
    // Response body is consumed by the platform, killing any unawaited
    // promises (`void audit(...)`) before they hit the audit_log insert.
    await audit(
      {
        event: 'pdf.exported',
        entityType: 'purchase_order',
        entityId: id,
        extra: { format: 'pdf' },
      },
      ctx,
    );

    const poNumber = (loaded.po as { po_number?: string }).po_number ?? '';
    // `renderToStream` is typed as the structural NodeJS.ReadableStream;
    // at runtime it's a `stream.Readable` from node:stream, which is
    // what `Readable.toWeb` accepts. The cast here just bridges the
    // structural type to the concrete one — no shape change.
    const webStream = Readable.toWeb(stream as Readable) as ReadableStream<Uint8Array>;
    return new NextResponse(webStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': contentDispositionHeader(
          'inline',
          'po-',
          poNumber,
          '.pdf',
          id.slice(0, 8) || 'purchase-order',
        ),
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) {
      // Every ServiceError keeps its real status (serviceErrorStatus): a
      // permanent refusal is not an outage. An internal_error's public
      // message is already generic; its cause is reported.
      if (e.code === 'internal_error') {
        void reportError(e, { tag: 'pdf.purchase_order', extra: { detail: e.internalDetail ?? null } });
      }
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: serviceErrorStatus(e.code) },
      );
    }
    void reportError(e, { tag: 'pdf.purchase_order' });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
