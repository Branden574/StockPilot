import { NextResponse, type NextRequest } from 'next/server';
import { Readable } from 'node:stream';
import { renderToStream } from '@react-pdf/renderer';

import { apiReadContext } from '@/server/lib/api-read-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { prefetchImagesAsDataUris, prefetchPdfLogo } from '@/lib/pdf/image-prefetch';
import { REPORT_PDF_SECTIONS } from '@/lib/pdf/report-configs';
import { reportPdfTooManyRowsReason } from '@/lib/pdf/report-row-limit';
import {
  ReportTablePdf,
  type ReportSection,
  type ReportRow,
} from '@/lib/pdf/report-table';
import {
  formatCurrencyForPdf,
  formatDateForPdf,
  formatNumberForPdf,
} from '@/lib/pdf/styles';
import {
  reportExportErrorResponse,
  reportExportNotFound,
  reportExportUnauthenticated,
} from '@/lib/reports/export-errors';
import { type ReportSlug } from '@/lib/reports/report-access';
import {
  bundleShortagesCutCopy,
  bundleShortagesCutSubtitle,
  itemCostHistoryCutCopy,
  itemCostHistoryCutSubtitle,
  supplierScorecardCutCopy,
  supplierScorecardCutSubtitle,
} from '@/lib/reports/read-cut-copy';
import { costHistoryRows } from '@/lib/reports/row-order';
import { audit } from '@/server/services/audit';
import { assertPermission, ServiceError, type ServiceContext } from '@/server/services/context';
import { ItemImagesService } from '@/server/services/item-images';
import { ReportsService } from '@/server/services/reports';

import { isUuid, resolveOrgTimezone } from '@stockpilot/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const RANGE_DEFAULT = 30;

function parseDays(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return RANGE_DEFAULT;
  return Math.min(Math.max(Math.floor(n), 1), 365);
}

/**
 * A PDF past REPORT_PDF_MAX_ROWS is refused here, with its sentence, before
 * any photo is fetched or byte rendered. `shorterPeriod`: the report's rows
 * follow a period the caller can shorten.
 */
function refuseTooManyRows(rowCount: number, shorterPeriod: boolean): void {
  const reason = reportPdfTooManyRowsReason(rowCount, { shorterPeriod });
  if (reason) {
    throw new ServiceError('validation_error', reason, { reason: 'too_many_rows', count: rowCount });
  }
}

/** Same filename convention as the CSV dispatcher: `{slug}-{stamp}-{suffix}.pdf`. */
function pdfFilename(slug: string, suffix?: string): string {
  const stamp = new Date().toISOString().slice(0, 10);
  const tail = suffix ? `-${suffix}` : '';
  return `${slug}-${stamp}${tail}.pdf`;
}

/**
 * Single dispatcher mirroring `app/api/reports/[slug]/csv/route.ts`. Each
 * slug builds a list of report sections (columns + rows + optional image
 * column) and the shared `ReportTablePdf` component renders them into a
 * paginated PDF.
 *
 * Per-item reports (inventory-valuation, reorder-forecast, dead-stock,
 * velocity-class, bundle-shortages, shrinkage, and the top-movers section
 * of stock-movements) request the image column AND collect itemIds — the
 * route then batches one signed-URL lookup via ItemImagesService so each
 * row gets its primary thumbnail next to the title.
 *
 * Aggregate reports (supplier-scorecard, bundle-activity, by-type section
 * of stock-movements) omit the image column entirely.
 */
/** The reports this dispatcher renders as PDF. */
const PDF_REPORTS: ReadonlySet<string> = new Set<ReportSlug>([
  'inventory-valuation',
  'stock-movements',
  'reorder-forecast',
  'supplier-scorecard',
  'velocity-class',
  'dead-stock',
  'bundle-activity',
  'bundle-shortages',
  'shrinkage',
  'item-cost-history',
]);

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const url = new URL(request.url);

  let ctx: ServiceContext | null = null;
  try {
    // In order, so a refused caller never spends the shared export budget:
    // a session (401); reports:export with the MFA step-up (403); a known
    // report (404); reports:read and the report's modules (403); the request
    // (400); then the export limit (429). Same order as the CSV dispatcher.
    const read = await apiReadContext(request);
    if ('response' in read) return read.response;
    ctx = read.ctx;
    if (!ctx) return reportExportUnauthenticated(request);
    assertPermission(ctx, 'reports:export');
    if (!PDF_REPORTS.has(slug)) {
      return reportExportNotFound();
    }
    const reportsSvc = new ReportsService(ctx);
    reportsSvc.gate(slug as ReportSlug);
    if (slug === 'item-cost-history') {
      const itemId = url.searchParams.get('itemId');
      if (!itemId) throw new ServiceError('validation_error', 'itemId is required');
      if (!isUuid(itemId)) throw new ServiceError('validation_error', 'Choose an item.');
    }
    if (slug === 'inventory-valuation') {
      // Optional; when present it must be a charter id (a uuid). Checked here
      // so a malformed request is a 400 that spends no export budget.
      const charterId = url.searchParams.get('charterId')?.trim() || null;
      if (charterId && !isUuid(charterId)) {
        throw new ServiceError('validation_error', 'Choose a charter.');
      }
    }
    const limited = await exportRateLimited(request, ctx.userId, ctx.organizationId);
    if (limited) return limited;

    const imagesSvc = new ItemImagesService(ctx);

    // ?photos=0 (or =false / =no) skips the image phase entirely.
    // The PDF renders ~2x faster and is smaller — useful for archival
    // exports where photos aren't needed. Defaults to "on": photos
    // are the richer default and the only reason to skip is speed.
    const photosParam = url.searchParams.get('photos');
    const photosDisabled =
      photosParam === '0' || photosParam === 'false' || photosParam === 'no';

    // Org name + logo for the branded header. Same lookup the
    // inventory-snapshot route does; org row is tiny so the extra query
    // is negligible.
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

    // ── Slug dispatch ───────────────────────────────────────────────
    let title = '';
    let subtitle = '';
    let footerNote: string | undefined;
    let sections: ReportSection[] = [];
    let suffix: string | undefined;
    let auditExtra: Record<string, unknown> = {};

    if (slug === 'inventory-valuation') {
      const charterId = url.searchParams.get('charterId');
      const data = await reportsSvc.inventoryValuation({ charterId });
      title = 'Inventory valuation';
      // Resolve a display name for the subtitle when charter-scoped. Best
      // effort only — org-scoped lookup, so a foreign charterId (which
      // inventoryValuation() already turned into an empty report) just falls
      // back to showing the raw id rather than failing the PDF. A charterId
      // that is not a uuid was refused (400) before the export budget.
      let charterLabel: string | null = null;
      if (charterId) {
        const { data: charterRow } = await ctx.supabase
          .from('charters')
          .select('name')
          .eq('organization_id', ctx.organizationId)
          .eq('id', charterId)
          .maybeSingle();
        charterLabel = (charterRow as { name?: string } | null)?.name ?? charterId;
        suffix = 'charter';
      }
      subtitle = charterLabel
        ? `as of ${formatDateForPdf(new Date(), orgTimeZone)} · Charter: ${charterLabel}`
        : `as of ${formatDateForPdf(new Date(), orgTimeZone)}`;
      refuseTooManyRows(data.rows.length, false);
      const itemIds = photosDisabled ? [] : data.rows.map((r) => r.itemId);
      const thumbs = await primaryThumbsByItemId(imagesSvc, itemIds, request.signal);
      sections = [
        {
          ...REPORT_PDF_SECTIONS['inventory-valuation']![0]!,
          rows: data.rows.map((r): ReportRow => ({
            imageUrl: thumbs.get(r.itemId) ?? null,
            cells: {
              sku: r.sku,
              name: r.name,
              warehouse: r.warehouseName ?? '',
              category: r.categoryName ?? '',
              qty: formatNumberForPdf(r.quantityOnHand),
              unit: formatCurrencyForPdf(r.unitCost),
              value: formatCurrencyForPdf(r.value),
            },
          })),
        },
      ];
      footerNote = `${formatNumberForPdf(data.itemCount)} items · ${formatNumberForPdf(data.totalUnits)} units · total value ${formatCurrencyForPdf(data.totalValue)}`;
      auditExtra = { item_count: data.itemCount, total_value: data.totalValue, charter_id: charterId ?? undefined };
    } else if (slug === 'stock-movements') {
      const days = parseDays(url.searchParams.get('days'));
      const data = await reportsSvc.movementSummary(days);
      title = 'Stock movements';
      subtitle = `Last ${days} days`;
      suffix = `${days}d`;
      const itemIds = photosDisabled ? [] : data.topMovers.map((r) => r.itemId);
      const thumbs = await primaryThumbsByItemId(imagesSvc, itemIds, request.signal);
      sections = [
        {
          ...REPORT_PDF_SECTIONS['stock-movements']![0]!,
          rows: data.byType.map((t): ReportRow => ({
            cells: {
              type: t.movementType,
              count: formatNumberForPdf(t.count),
              total: formatNumberForPdf(t.totalQty),
            },
          })),
        },
        {
          ...REPORT_PDF_SECTIONS['stock-movements']![1]!,
          rows: data.topMovers.map((r): ReportRow => ({
            imageUrl: thumbs.get(r.itemId) ?? null,
            cells: {
              sku: r.sku,
              name: r.name,
              movements: formatNumberForPdf(r.movementCount),
              in: formatNumberForPdf(r.totalIn),
              out: formatNumberForPdf(r.totalOut),
              net: formatNumberForPdf(r.netChange),
            },
          })),
        },
      ];
      auditExtra = { days, top_movers: data.topMovers.length };
    } else if (slug === 'reorder-forecast') {
      const data = await reportsSvc.reorderForecast();
      title = 'Reorder forecast';
      subtitle = `as of ${formatDateForPdf(new Date(), orgTimeZone)}`;
      refuseTooManyRows(data.rows.length, false);
      const itemIds = photosDisabled ? [] : data.rows.map((r) => r.itemId);
      const thumbs = await primaryThumbsByItemId(imagesSvc, itemIds, request.signal);
      sections = [
        {
          ...REPORT_PDF_SECTIONS['reorder-forecast']![0]!,
          rows: data.rows.map((r): ReportRow => ({
            imageUrl: thumbs.get(r.itemId) ?? null,
            cells: {
              sku: r.sku,
              name: r.name,
              warehouse: r.warehouseName ?? '',
              qty: formatNumberForPdf(r.quantityOnHand),
              reorder_at: formatNumberForPdf(r.reorderPoint),
              reorder_qty: formatNumberForPdf(r.reorderQuantity),
              deficit: formatNumberForPdf(r.deficit),
              unit: formatCurrencyForPdf(r.unitCost),
              est: formatCurrencyForPdf(r.estimatedReorderCost),
            },
          })),
        },
      ];
      footerNote = `${formatNumberForPdf(data.totalItems)} items need restock · total deficit ${formatNumberForPdf(data.totalDeficit)} units`;
      auditExtra = { item_count: data.totalItems, total_deficit: data.totalDeficit };
    } else if (slug === 'supplier-scorecard') {
      const days = parseDays(url.searchParams.get('days'));
      const data = await reportsSvc.supplierScorecard(days);
      refuseTooManyRows(data.rows.length, false);
      title = 'Supplier scorecard';
      const scorecardCutSubtitle = supplierScorecardCutSubtitle(data.readCut);
      subtitle = scorecardCutSubtitle
        ? `Last ${days} days · ${scorecardCutSubtitle}`
        : `Last ${days} days`;
      footerNote = supplierScorecardCutCopy(data.readCut) ?? undefined;
      suffix = `${days}d`;
      sections = [
        {
          ...REPORT_PDF_SECTIONS['supplier-scorecard']![0]!,
          rows: data.rows.map((r): ReportRow => ({
            cells: {
              supplier: r.supplierName,
              pos: r.totalPos,
              open_pos: r.openPos,
              open_value: formatCurrencyForPdf(r.openValue),
              spend: formatCurrencyForPdf(r.totalSpend),
              on_time: r.onTimeRate == null ? '—' : `${(r.onTimeRate * 100).toFixed(1)}%`,
              lead: r.avgLeadDays == null ? '—' : `${r.avgLeadDays.toFixed(1)}d`,
              fill: r.fillRate == null ? '—' : `${(r.fillRate * 100).toFixed(1)}%`,
              last: r.lastReceivedAt
                ? formatDateForPdf(new Date(r.lastReceivedAt), orgTimeZone)
                : '—',
            },
          })),
        },
      ];
      auditExtra = { days, suppliers: data.rows.length };
    } else if (slug === 'velocity-class') {
      const days = parseDays(url.searchParams.get('days'));
      const data = await reportsSvc.velocityClass(days);
      title = 'Velocity class';
      subtitle = `Last ${days} days · A=${data.summary.A} B=${data.summary.B} C=${data.summary.C} D=${data.summary.D}`;
      suffix = `${days}d`;
      refuseTooManyRows(data.rows.length, false);
      const itemIds = photosDisabled ? [] : data.rows.map((r) => r.itemId);
      // N4: this report lists every item, and a long list with photos took 60
      // to 239 seconds. It prints photos for the first rows only, and says so.
      const thumbs = await primaryThumbsByItemId(
        imagesSvc,
        itemIds,
        request.signal,
        VELOCITY_PDF_IMAGE_ROW_CAP,
      );
      if (!photosDisabled && data.rows.length > VELOCITY_PDF_IMAGE_ROW_CAP) {
        footerNote = `Photos are shown for the first ${formatNumberForPdf(VELOCITY_PDF_IMAGE_ROW_CAP)} of ${formatNumberForPdf(data.rows.length)} items.`;
      }
      sections = [
        {
          ...REPORT_PDF_SECTIONS['velocity-class']![0]!,
          rows: data.rows.map((r): ReportRow => ({
            imageUrl: thumbs.get(r.itemId) ?? null,
            cells: {
              class: r.velocityClass,
              sku: r.sku,
              name: r.name,
              warehouse: r.warehouseName ?? '',
              category: r.categoryName ?? '',
              qty: formatNumberForPdf(r.quantityOnHand),
              unit: formatCurrencyForPdf(r.unitCost),
              units_out: formatNumberForPdf(r.unitsOut),
              value_out: formatCurrencyForPdf(r.valueOut),
              last_out: r.lastOutAt ? formatDateForPdf(new Date(r.lastOutAt), orgTimeZone) : '—',
            },
          })),
        },
      ];
      auditExtra = { days, items: data.rows.length };
    } else if (slug === 'dead-stock') {
      const days = parseDays(url.searchParams.get('days'));
      const data = await reportsSvc.deadStock(days);
      title = 'Dead stock';
      subtitle = `Stagnant ${days}+ days · total carrying ${formatCurrencyForPdf(data.totalCarryingValue)}`;
      suffix = `${days}d`;
      refuseTooManyRows(data.rows.length, false);
      const itemIds = photosDisabled ? [] : data.rows.map((r) => r.itemId);
      const thumbs = await primaryThumbsByItemId(imagesSvc, itemIds, request.signal);
      sections = [
        {
          ...REPORT_PDF_SECTIONS['dead-stock']![0]!,
          rows: data.rows.map((r): ReportRow => ({
            imageUrl: thumbs.get(r.itemId) ?? null,
            cells: {
              sku: r.sku,
              name: r.name,
              warehouse: r.warehouseName ?? '',
              category: r.categoryName ?? '',
              qty: formatNumberForPdf(r.quantityOnHand),
              unit: formatCurrencyForPdf(r.unitCost),
              carry: formatCurrencyForPdf(r.carryingValue),
              age: formatNumberForPdf(r.ageDays),
              stagnant: `≥${r.stagnantDays}`,
            },
          })),
        },
      ];
      auditExtra = { days, items: data.rows.length, total_carrying: data.totalCarryingValue };
    } else if (slug === 'bundle-activity') {
      const days = parseDays(url.searchParams.get('days'));
      const data = await reportsSvc.bundleActivity(days);
      refuseTooManyRows(data.rows.length, false);
      title = 'Bundle activity';
      subtitle = `Last ${days} days`;
      suffix = `${days}d`;
      sections = [
        {
          ...REPORT_PDF_SECTIONS['bundle-activity']![0]!,
          rows: data.rows.map((r): ReportRow => ({
            cells: {
              bundle: r.bundleName,
              sku: r.bundleSku ?? '—',
              runs: formatNumberForPdf(r.runs),
              kits: formatNumberForPdf(r.kitsOut),
              value: formatCurrencyForPdf(r.componentValueOut),
              top: r.topWarehouseName ?? '—',
              last: r.lastRunAt ? formatDateForPdf(new Date(r.lastRunAt), orgTimeZone) : '—',
            },
          })),
        },
      ];
      auditExtra = { days, bundles: data.rows.length };
    } else if (slug === 'bundle-shortages') {
      const days = parseDays(url.searchParams.get('days'));
      const data = await reportsSvc.bundleShortages(days);
      title = 'Bundle shortages';
      const cutSubtitle = bundleShortagesCutSubtitle(data.readCut);
      subtitle = cutSubtitle ? `Last ${days} days · ${cutSubtitle}` : `Last ${days} days`;
      footerNote = bundleShortagesCutCopy(data.readCut) ?? undefined;
      suffix = `${days}d`;
      refuseTooManyRows(data.rows.length, true);
      const itemIds = photosDisabled ? [] : data.rows.map((r) => r.itemId);
      const thumbs = await primaryThumbsByItemId(imagesSvc, itemIds, request.signal);
      sections = [
        {
          ...REPORT_PDF_SECTIONS['bundle-shortages']![0]!,
          rows: data.rows.map((r): ReportRow => ({
            imageUrl: thumbs.get(r.itemId) ?? null,
            cells: {
              sku: r.itemSku,
              item: r.itemName,
              events: formatNumberForPdf(r.events),
              short: formatNumberForPdf(r.unitsShort),
              last: r.lastShortAt ? formatDateForPdf(new Date(r.lastShortAt), orgTimeZone) : '—',
            },
          })),
        },
      ];
      auditExtra = { days, items: data.rows.length };
    } else if (slug === 'shrinkage') {
      const days = parseDays(url.searchParams.get('days'));
      const data = await reportsSvc.shrinkage(days);
      title = 'Shrinkage';
      subtitle = `Last ${days} days · total units ${formatNumberForPdf(data.totalUnits)} · cost impact ${formatCurrencyForPdf(data.totalCost)}`;
      suffix = `${days}d`;
      refuseTooManyRows(data.rows.length, true);
      const itemIds = photosDisabled ? [] : data.rows.map((r) => r.itemId);
      const thumbs = await primaryThumbsByItemId(imagesSvc, itemIds, request.signal);
      sections = [
        {
          ...REPORT_PDF_SECTIONS['shrinkage']![0]!,
          rows: data.rows.map((r): ReportRow => ({
            imageUrl: thumbs.get(r.itemId) ?? null,
            cells: {
              when: formatDateForPdf(new Date(r.createdAt), orgTimeZone),
              sku: r.sku,
              item: r.itemName,
              units: formatNumberForPdf(r.quantityChange),
              unit: formatCurrencyForPdf(r.unitCost),
              cost: formatCurrencyForPdf(r.costImpact),
              reason: r.reason ?? '—',
              notes: r.notes ?? '—',
            },
          })),
        },
      ];
      auditExtra = { days, events: data.rows.length, total_cost: data.totalCost };
    } else if (slug === 'item-cost-history') {
      // Present and a uuid: checked above, before the export budget.
      const itemId = url.searchParams.get('itemId')!;
      const since = url.searchParams.get('since') ?? undefined;
      const until = url.searchParams.get('until') ?? undefined;
      // The report form: the gate, then the item read with the caller's
      // client (another warehouse's or category's item is not_found).
      const data = await reportsSvc.itemCostHistoryReport(itemId, { since, until });

      // Resolve item name for the PDF title — org-scoped, fail-closed.
      const { data: itemRow } = await ctx.supabase
        .from('inventory_items')
        .select('sku, name')
        .eq('id', itemId)
        .eq('organization_id', ctx.organizationId)
        .maybeSingle();

      const itemLabel = itemRow
        ? `${(itemRow as { sku: string; name: string }).sku} · ${(itemRow as { sku: string; name: string }).name}`
        : itemId;

      title = `Item cost history: ${itemLabel}`;
      const dateRange = since && until ? ` · ${since} – ${until}` : since ? ` · from ${since}` : until ? ` · until ${until}` : '';
      const costCutSubtitle = itemCostHistoryCutSubtitle(data.readCut);
      subtitle = `${data.series.length} supplier${data.series.length !== 1 ? 's' : ''} · ${data.pointCount} observation${data.pointCount !== 1 ? 's' : ''}${dateRange}${costCutSubtitle ? ` · ${costCutSubtitle}` : ''}`;
      const costFigures =
        [
          data.lastUnitCost != null ? `Last: ${formatCurrencyForPdf(data.lastUnitCost)}` : null,
          data.avgUnitCost != null ? `Average: ${formatCurrencyForPdf(data.avgUnitCost)}` : null,
        ]
          .filter(Boolean)
          .join(' · ') || undefined;
      // A source whose read reached its ceiling says so under the figures.
      footerNote =
        [costFigures, itemCostHistoryCutCopy(data.readCut)].filter(Boolean).join('\n') || undefined;

      // Every supplier's points in one chronological list, in the page's
      // order (costHistoryRows).
      const allPoints = costHistoryRows(data.series);
      refuseTooManyRows(allPoints.length, true);

      sections = [
        {
          ...REPORT_PDF_SECTIONS['item-cost-history']![0]!,
          rows: allPoints.map((p): ReportRow => ({
            cells: {
              supplier: p.supplier,
              date: formatDateForPdf(new Date(p.date), orgTimeZone),
              unit: formatCurrencyForPdf(p.unitCost),
              source: p.source === 'receipt' ? 'Receipt' : 'PO',
            },
          })),
        },
      ];
      auditExtra = { item_id: itemId, point_count: data.pointCount, since, until };
    } else {
      return reportExportNotFound();
    }

    // ── Render ──────────────────────────────────────────────────────
    const stream = await renderToStream(
      <ReportTablePdf
        orgName={orgName}
        orgLogoUrl={orgLogoUrl}
        timeZone={orgTimeZone}
        title={title}
        subtitle={subtitle}
        sections={sections}
        footerNote={footerNote}
      />,
    );

    // Await audit before streaming (same rationale as the inventory-
    // snapshot PDF: serverless functions wind down once the response
    // body is consumed, dropping any unawaited promise).
    await audit(
      {
        event: 'pdf.exported',
        entityType: 'report',
        entityId: null,
        extra: { format: 'pdf', slug, ...auditExtra },
      },
      ctx,
    );

    const filename = pdfFilename(slug, suffix);
    const webStream = Readable.toWeb(stream as Readable) as ReadableStream<Uint8Array>;
    return new NextResponse(webStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        // 60s browser cache. Clicking the same PDF a second time
        // within a minute is instant from the browser disk cache.
        // private so shared caches (CDN edges) don't store per-user
        // PDFs — these are auth-gated and shouldn't be cached
        // outside the user's browser.
        'Cache-Control': 'private, max-age=60',
      },
    });
  } catch (e) {
    return reportExportErrorResponse(e, `reports.pdf.${slug}`, ctx?.organizationId);
  }
}

/**
 * Hard cap on how many rows per section get inline thumbnails. Beyond
 * this, rows render the placeholder square. Keeps total PDF size and
 * fetch volume bounded even with very long reports.
 */
// Photos are embedded for the first N rows (in report order). 100 was far too
// low — a ~350-item inventory-valuation report showed photos only on the first
// ~7 of 21 pages, the rest blank (no disclosure). Raised to 1000 so normal/large
// reports show every photo; prefetchImagesAsDataUris now bounds fetch concurrency
// so a 1000-image cold render stays well under the 60s function budget. Reports
// above 1000 items still cap photos to the first 1000 (rare for an SMB inventory;
// revisit with a footer disclosure / pagination if it ever bites).
const PDF_IMAGE_ROW_CAP = 1000;

/** The Velocity class report's own, lower cap (N4): see its branch above. */
const VELOCITY_PDF_IMAGE_ROW_CAP = 200;

/**
 * Resolves item ids → small (200px) image bytes encoded as data:URIs,
 * ready to embed in react-pdf <Image src>. Two phases:
 *
 *   1. Sign a small image URL per item. Items with thumb_path get
 *      the stored 200px WebP; items without get the master URL with
 *      Supabase Storage's resize transform applied so we still
 *      fetch ~20-50 KB instead of the 2048px master.
 *   2. Pre-fetch all signed URLs in parallel and convert to base64
 *      data: URIs. react-pdf can then embed the bytes directly
 *      without any per-image HTTP at render time — the difference
 *      between a 30s render and a 2s render on long reports.
 *
 * Failures along the way (signing error, network blip, transform
 * disabled on the project) leave the item OUT of the result map; the
 * PDF row then renders the placeholder square. The PDF always finishes.
 */
async function primaryThumbsByItemId(
  imagesSvc: ItemImagesService,
  itemIds: string[],
  signal: AbortSignal,
  rowCap: number = PDF_IMAGE_ROW_CAP,
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(itemIds.filter((v): v is string => Boolean(v))));
  if (unique.length === 0) return new Map();

  // Respect the row cap — first N items in report order get photos.
  const capped = unique.slice(0, rowCap);

  // Phase 1: sign per-item URLs (thumb path OR transformed master).
  const urlByItem = await imagesSvc.primaryImagesForServerDecoding(capped, 200);
  if (urlByItem.size === 0) return new Map();

  // Phase 2: parallel-fetch into base64 data URIs. Failed fetches
  // are simply omitted from the prefetched map; the row falls back
  // to the placeholder square in the PDF.
  const dataUriByItem = await prefetchImagesAsDataUris(urlByItem.entries(), { signal });
  const out = new Map<string, string>();
  for (const [itemId, dataUri] of dataUriByItem) {
    if (dataUri) out.set(itemId, dataUri);
  }
  return out;
}
