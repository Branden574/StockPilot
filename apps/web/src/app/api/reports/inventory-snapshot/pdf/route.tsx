import { NextResponse, type NextRequest } from 'next/server';
import { Readable } from 'node:stream';
import { renderToStream } from '@react-pdf/renderer';

import { resolveOrgTimezone } from '@stockpilot/core';

import { apiReadContext } from '@/server/lib/api-read-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { prefetchImagesAsDataUris, prefetchPdfLogo } from '@/lib/pdf/image-prefetch';
import {
  InventorySnapshotPdf,
  type SnapshotPdfRow,
  type SnapshotPdfWarehouseGroup,
} from '@/lib/pdf/inventory-snapshot';
import { audit } from '@/server/services/audit';
import { reportExportErrorResponse, reportExportUnauthenticated } from '@/lib/reports/export-errors';
import { assertPermission, type ServiceContext } from '@/server/services/context';
import { ItemImagesService } from '@/server/services/item-images';
import { ReportsService } from '@/server/services/reports';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  let ctx: ServiceContext | null = null;
  try {
    // In order, so a refused caller never spends the shared export budget:
    // a session (401); reports:export with the MFA step-up (403);
    // reports:read (the valuation report's gate, 403); then the export limit
    // (429). The service checks the same gate again before it reads.
    const read = await apiReadContext(req);
    if ('response' in read) return read.response;
    ctx = read.ctx;
    if (!ctx) return reportExportUnauthenticated(req);
    assertPermission(ctx, 'reports:export');
    const reportsSvc = new ReportsService(ctx);
    reportsSvc.gate('inventory-valuation');
    const limited = await exportRateLimited(req, ctx.userId, ctx.organizationId);
    if (limited) return limited;

    // ?photos=0 (or =false / =no) skips the image phase entirely.
    // PDF renders ~2x faster and is smaller; useful for archival
    // exports. Default = photos on.
    const url = new URL(req.url);
    const photosParam = url.searchParams.get('photos');
    const photosDisabled =
      photosParam === '0' || photosParam === 'false' || photosParam === 'no';

    // ReportsService.inventoryValuation() already returns rows enriched
    // with warehouseName + categoryName + value, plus warehouse-access
    // scoping via RLS — exactly the shape we need for the snapshot PDF.
    //
    // withLocations: each row also carries its bin label and its primary
    // location's name, read in the SAME paged stream. The route used to read
    // them again with `.in('id', <every item in the org>)` and then
    // `.in('id', <their locations>)`, errors ignored: past ~215 items the
    // local gateway refused it and past ~395 production failed after ~7 s of
    // retries, and either way every Location cell printed blank.
    const data = await reportsSvc.inventoryValuation({ withLocations: true });

    // `bin_location` is the human-readable label set by the rack picker on
    // items; when blank we fall back to the primary location's name.
    const locationFor = (r: (typeof data.rows)[number]): string | null => {
      const bin = r.binLocation?.trim() ?? '';
      return bin || r.primaryLocationName || null;
    };

    const groupsByWarehouse = new Map<string, SnapshotPdfRow[]>();
    for (const r of data.rows) {
      const key = r.warehouseName ?? 'Unassigned';
      const list = groupsByWarehouse.get(key) ?? [];
      list.push({
        // Internal field — used below to attach imageDataUri after
        // the groups are sorted. Not rendered.
        itemId: r.itemId,
        sku: r.sku,
        name: r.name,
        categoryName: r.categoryName,
        location: locationFor(r),
        quantityOnHand: r.quantityOnHand,
        unitCost: r.unitCost,
        value: r.value,
      });
      groupsByWarehouse.set(key, list);
    }

    const groups: SnapshotPdfWarehouseGroup[] = [...groupsByWarehouse.entries()]
      .map(([warehouseName, rows]) => {
        const subtotalUnits = rows.reduce((s, r) => s + r.quantityOnHand, 0);
        const subtotalValue = rows.reduce((s, r) => s + r.value, 0);
        // Highest-value rows first inside each warehouse so the page is
        // self-explanatory if it gets truncated/printed partially.
        const sorted = [...rows].sort((a, b) => b.value - a.value);
        return { warehouseName, rows: sorted, subtotalUnits, subtotalValue };
      })
      .sort((a, b) => b.subtotalValue - a.subtotalValue);

    // ── Attach item photos ─────────────────────────────────────────
    // Walk the groups in display order, collect itemIds up to the
    // image-row cap, resolve each to a small (200px) signed URL —
    // pre-resized thumb_path when available, transformed master
    // otherwise — then parallel-fetch them into base64 data URIs so
    // react-pdf can embed without any per-image HTTP at render time.
    //
    // Top-N policy: the FIRST N items in display order (highest-value
    // warehouses first, highest-value items within each warehouse)
    // get photos. Beyond N, rows render the placeholder square. Keeps
    // PDF size + render time bounded on large catalogs.
    const PDF_SNAPSHOT_IMAGE_CAP = 100;
    const orderedItemIds: string[] = [];
    for (const g of groups) {
      for (const row of g.rows) {
        if (row.itemId && orderedItemIds.length < PDF_SNAPSHOT_IMAGE_CAP) {
          orderedItemIds.push(row.itemId);
        }
      }
    }
    if (!photosDisabled && orderedItemIds.length > 0) {
      const imagesSvc = new ItemImagesService(ctx);
      const urlByItem = await imagesSvc.primaryImagesForServerDecoding(
        orderedItemIds,
        200,
      );
      const dataUriByItem = await prefetchImagesAsDataUris(urlByItem.entries(), {
        signal: req.signal,
      });
      // Mutate rows in place — attaches imageDataUri where one
      // resolved. Rows without an entry stay with imageDataUri
      // undefined, which renders the placeholder.
      for (const g of groups) {
        for (const row of g.rows) {
          if (!row.itemId) continue;
          const dataUri = dataUriByItem.get(row.itemId);
          if (dataUri) row.imageDataUri = dataUri;
        }
      }
    }

    const { data: org } = await ctx.supabase
      .from('organizations')
      .select('name, logo_url, timezone')
      .eq('id', ctx.organizationId)
      .maybeSingle();
    const orgName = ((org as { name?: string | null })?.name ?? 'StockPilot') || 'StockPilot';
    // The logo as bytes, never the stored URL (prefetchPdfLogo): react-pdf
    // fetches a URL, or reads a path, itself, and an org admin can store any
    // value in logo_url.
    const orgLogoUrl = await prefetchPdfLogo((org as { logo_url?: string | null })?.logo_url);
    const orgTimeZone = resolveOrgTimezone((org as { timezone?: string | null } | null)?.timezone);

    // Capture a single "now" so the asOf shown in the PDF body matches
    // the date stamped on the filename. Two separate `new Date()` calls
    // could span a midnight boundary and confuse end-users diffing
    // reports.
    const now = new Date();
    const asOf = now.toISOString();
    const stream = await renderToStream(
      <InventorySnapshotPdf
        org={{ name: orgName, logoUrl: orgLogoUrl }}
        groups={groups}
        totals={{
          units: data.totalUnits,
          value: data.totalValue,
          itemCount: data.itemCount,
        }}
        asOf={asOf}
        timeZone={orgTimeZone}
      />,
    );

    // Await before streaming — see PO PDF route for the rationale: on
    // Vercel the function can wind down as soon as the body is consumed,
    // dropping any unawaited audit promise.
    await audit(
      {
        event: 'pdf.exported',
        entityType: 'inventory_snapshot',
        entityId: null,
        extra: {
          format: 'pdf',
          item_count: data.itemCount,
          total_value: data.totalValue,
        },
      },
      ctx,
    );

    const stamp = asOf.slice(0, 10);
    const filename = `inventory-snapshot-${stamp}.pdf`;
    // `renderToStream` is typed as NodeJS.ReadableStream; at runtime it's
    // a Node `stream.Readable` which is what `Readable.toWeb` accepts.
    const webStream = Readable.toWeb(stream as Readable) as ReadableStream<Uint8Array>;
    return new NextResponse(webStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        // 60s browser cache. Clicking the same snapshot twice
        // within a minute is instant from the browser disk cache.
        // private — these PDFs are auth-gated, no shared-cache.
        'Cache-Control': 'private, max-age=60',
      },
    });
  } catch (e) {
    return reportExportErrorResponse(e, 'pdf.inventory_snapshot', ctx?.organizationId);
  }
}
