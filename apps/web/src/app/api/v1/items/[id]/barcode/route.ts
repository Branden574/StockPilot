import { NextResponse, type NextRequest } from 'next/server';

import { isUuid } from '@stockpilot/core';

import { apiReadContext } from '@/server/lib/api-read-context';
import { reportError } from '@/lib/error-reporter';
import { assertPermission, ServiceError, serviceErrorStatus } from '@/server/services/context';
import { InventoryService } from '@/server/services/inventory';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Returns a PNG barcode (Code 128) or QR code for the given item.
 * Query: ?type=qr|code128 (default code128)
 *        ?value=<override> (defaults to barcode || sku)
 *
 * Auth note: API routes don't run the proxy middleware, so the validated
 * x-pathname / user-id headers we usually rely on aren't present. Use
 * withApiContext() — it auths via Supabase cookies and returns null on
 * failure so we can respond with a real 401 PNG-less response instead
 * of redirecting (the previous code redirected to /signin, and the
 * <img> tag rendered as a broken-image icon in the Print Label dialog).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const url = new URL(req.url);
    const type = url.searchParams.get('type') ?? 'code128';
    const valueOverride = url.searchParams.get('value');

    const read = await apiReadContext(req);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) return signedOutAnswer(req, 'unauthenticated');
    // A malformed id is a 400 before anything is read with it (B63).
    if (!isUuid(id)) return new NextResponse('That item id is not valid.', { status: 400 });
    // The permission the item's page asks, before the item is read.
    assertPermission(ctx, 'items:read');
    const svc = new InventoryService(ctx);
    const item = await svc.get(id);

    // Resolve a printable value with sensible fallbacks. Order:
    //   1. ?value=<override>           (explicit caller override)
    //   2. item.barcode                (real linear barcode from vendor)
    //   3. item.sku                    (auto-generated on create)
    //   4. item.id                     (always present — last-resort
    //                                   so label printing never fails
    //                                   on items missing SKU/barcode)
    // For QR codes we ignore the value lookup entirely below — the QR
    // encodes the public item URL — so the only failure mode here is
    // a Code-128 barcode for an item with literally nothing to encode,
    // which we now also avoid by falling back to the id.
    const itemBarcode =
      typeof item.barcode === 'string' && item.barcode.trim().length > 0
        ? item.barcode.trim()
        : null;
    const itemSku =
      typeof item.sku === 'string' && item.sku.trim().length > 0
        ? item.sku.trim()
        : null;
    const value =
      (valueOverride && valueOverride.trim().length > 0
        ? valueOverride.trim()
        : null) ??
      itemBarcode ??
      itemSku ??
      String((item as { id?: string }).id ?? id);

    let png: Buffer;
    if (type === 'qr') {
      // QR encodes a PUBLIC, unauthenticated URL so anyone with a phone
      // camera can scan the sticker and see basic item info — no
      // StockPilot account required. The /p/items/[id] page strips
      // quantities, costs, supplier, location, and internal notes
      // before rendering (see server/services/public-items.ts). Team
      // members signed in to the dashboard can still navigate to the
      // full editable view from inside the app. The mobile scanner
      // detects either URL shape — see apps/mobile/app/(tabs)/scan.tsx.
      // Code 128 below stays as the bare value because linear barcodes
      // can't reliably carry long URLs.
      const origin =
        process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ?? req.nextUrl.origin;
      const itemUrl = `${origin}/p/items/${id}`;
      const mod = (await import('qrcode')) as unknown as {
        default?: { toBuffer: (text: string, opts: object) => Promise<Buffer> };
        toBuffer?: (text: string, opts: object) => Promise<Buffer>;
      };
      const toBuffer = mod.default?.toBuffer ?? mod.toBuffer;
      if (!toBuffer) throw new Error('qrcode module has no toBuffer export');
      png = await toBuffer(itemUrl, {
        type: 'png',
        width: 400,
        margin: 2,
        // Higher error-correction so partial smudges/curls on the
        // physical sticker still resolve cleanly.
        errorCorrectionLevel: 'M',
      });
    } else {
      // bwip-js v3+ requires the /node subpath for raster (PNG) output
      // on Node runtime — the bare 'bwip-js' import resolves to the
      // browser build that doesn't ship a Node Canvas implementation,
      // which is why toBuffer was throwing here.
      const mod = (await import('bwip-js/node')) as unknown as {
        default?: { toBuffer: (opts: object) => Promise<Buffer> };
        toBuffer?: (opts: object) => Promise<Buffer>;
      };
      const toBuffer = mod.default?.toBuffer ?? mod.toBuffer;
      if (!toBuffer) throw new Error('bwip-js/node module has no toBuffer export');
      png = await toBuffer({
        bcid: 'code128',
        text: value,
        scale: 3,
        height: 14,
        includetext: true,
        textxalign: 'center',
      });
    }

    return new NextResponse(png as unknown as ArrayBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) {
      // ServiceError messages are user-facing strings ("Item not found",
      // "Permission denied") that we control — safe to return. Each keeps its
      // real status (serviceErrorStatus): a failed read used to answer 403,
      // which read as Forbidden, with no report (B63). An internal_error's
      // public message is already generic; its cause is reported.
      if (e.code === 'internal_error') {
        void reportError(e, { tag: 'items.barcode', extra: { detail: e.internalDetail ?? null } });
      }
      return new NextResponse(e.message, { status: serviceErrorStatus(e.code) });
    }
    // Don't echo raw error messages — they can include stack-frame
    // file paths and Postgres internals. Send the real error to the
    // error reporter for investigation; the client gets a generic
    // string. The endpoint serves a PNG by content-type so the broken
    // image will be visible in the Label dialog without further info.
    void reportError(e, { tag: 'items.barcode' });
    return new NextResponse('barcode_render_failed', { status: 500 });
  }
}
