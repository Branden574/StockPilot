import { NextResponse, type NextRequest } from 'next/server';
import { zipSync } from 'fflate';

import { can } from '@stockpilot/core';

import { apiReadContext } from '@/server/lib/api-read-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { reportError } from '@/lib/error-reporter';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { contentDispositionHeader, safeFilenameFragment } from '@/lib/exports/filename';
import {
  renderPurchaseOrderPdfBytes,
  type LoadedPurchaseOrder,
} from '@/server/lib/purchase-order-pdf';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { audit } from '@/server/services/audit';
import { PoAttachmentsService } from '@/server/services/po-attachments';
import { PurchaseOrdersService } from '@/server/services/purchase-orders';
import { ServiceError } from '@/server/services/context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

/** The longest the zip waits for its purchase order PDF. */
const PDF_RENDER_LIMIT_MS = 20_000;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Ensure unique names within the zip (Slip.pdf, Slip (2).pdf, …). */
function dedupe(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let i = 2;
  let candidate = `${base} (${i})${ext}`;
  while (used.has(candidate)) {
    i += 1;
    candidate = `${base} (${i})${ext}`;
  }
  used.add(candidate);
  return candidate;
}

/**
 * "Download all" for a PO — a .zip of the PO PDF + every attached file. Gated on
 * purchase_orders:read (same as the PDF route). The PO PDF comes from the PDF
 * route's own builder (server/lib/purchase-order-pdf.tsx), called in this
 * request with this caller's context, so its generation lives in one place;
 * attachment bytes come from the private bucket via the (RLS-scoped) service.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const read = await apiReadContext(req);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });
    // A malformed id is a 400 before anything is read or spent (B63).
    const invalidId = invalidPathIdResponse(id, 'That purchase order id is not valid.');
    if (invalidId) return invalidId;
    if (!can(ctx, 'purchase_orders:read')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    // The export budget is spent only once the caller may have this export
    // (a refused caller must not spend it or trip the abuse alert).
    const limited = await exportRateLimited(req, ctx.userId, ctx.organizationId);
    if (limited) return limited;

    // The purchase order (its number names the files) — PurchaseOrdersService.get
    // also checks the caller may read it and that it is in this organization.
    const poSvc = new PurchaseOrdersService(ctx);
    let loaded: LoadedPurchaseOrder;
    try {
      loaded = await poSvc.get(id);
    } catch (e) {
      if (e instanceof ServiceError && e.code === 'not_found') {
        return NextResponse.json({ error: 'not_found' }, { status: 404 });
      }
      throw e;
    }
    const poNumber = ((loaded.po as { po_number?: string }).po_number ?? id) || id;

    const files: Record<string, Uint8Array> = {};

    // 1. PO PDF — the PDF route's own builder, in this request, with this
    // caller's context (every check above has passed for this purchase order).
    // Bounded at 20 s, as the earlier request to the PDF route was: a render
    // that takes longer is left out and the attachments still ship.
    try {
      let pdfTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        files[`${safeFilenameFragment(poNumber)}.pdf`] = await Promise.race([
          renderPurchaseOrderPdfBytes(ctx, id, loaded),
          new Promise<never>((_, reject) => {
            pdfTimer = setTimeout(
              () => reject(new Error('purchase order PDF render timed out')),
              PDF_RENDER_LIMIT_MS,
            );
          }),
        ]);
      } finally {
        clearTimeout(pdfTimer);
      }
      // Recorded as the PDF route records it.
      await audit(
        {
          event: 'pdf.exported',
          entityType: 'purchase_order',
          entityId: id,
          extra: { format: 'pdf' },
        },
        ctx,
      );
    } catch (e) {
      // Best-effort: still ship the attachments even if the PDF couldn't render.
      void reportError(e, { tag: 'po.attachments_zip.pdf' });
    }

    // 2. Attachments.
    const attachSvc = new PoAttachmentsService(ctx);
    const rows = await attachSvc.listRaw(id);
    const used = new Set<string>(Object.keys(files));
    for (const r of rows) {
      const bytes = await attachSvc.download(r.storage_path);
      if (!bytes) continue;
      const raw = r.file_name || r.storage_path.split('/').pop() || 'file';
      files[dedupe(safeFilenameFragment(raw), used)] = bytes;
    }

    if (Object.keys(files).length === 0) {
      return NextResponse.json({ error: 'nothing_to_download' }, { status: 404 });
    }

    const zipped = zipSync(files, { level: 6 });
    return new NextResponse(new Uint8Array(zipped), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDispositionHeader(
          'attachment',
          '',
          poNumber,
          '-files.zip',
          id.slice(0, 8) || 'purchase-order',
        ),
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    // A refusal keeps its own status (403, 404, ...); a fault is reported and
    // answered with the fixed sentence.
    return serviceErrorResponse(e, 'po.attachments_zip');
  }
}
