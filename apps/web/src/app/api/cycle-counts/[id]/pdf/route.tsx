import { NextResponse, type NextRequest } from 'next/server';
import { renderToBuffer } from '@react-pdf/renderer';

import {
  can,
  countFilterLabel,
  formatCycleCountNumber,
  parseCountFilterCriteria,
  parseCountSheetPart,
  resolveOrgTimezone,
  variantLabel,
} from '@stockpilot/core';

import { WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE } from '@/lib/auth/page-warehouse';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { forbiddenOrInternalResponse } from '@/server/lib/api-error-response';
import { apiReadContext } from '@/server/lib/api-read-context';
import {
  countSheetPartAlreadyPaid,
  exportRateLimited,
  noteCountSheetPrinted,
} from '@/lib/export-rate-limit';
import { reportError } from '@/lib/error-reporter';
import { countSheetMinPages, pdfPageCount } from '@/lib/pdf/count-sheet-pages';
import { countSheetLocationLabel } from '@/lib/pdf/count-sheet-location';
import { countSheetPart, orderCountSheetLines } from '@/lib/pdf/count-sheet-parts';
import { CycleCountSheetPdf, type CycleCountPdfLine } from '@/lib/pdf/cycle-count';
import { prefetchPdfLogo } from '@/lib/pdf/image-prefetch';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { audit } from '@/server/services/audit';
import { assertPermission, ServiceError, serviceErrorStatus } from '@/server/services/context';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { fetchAllRowsByIds, rawErrorText } from '@/server/services/lib/fetch-by-ids';
import { ProductGroupsService } from '@/server/services/product-groups';
import { fetchRackHoldingsByItem } from '@/server/services/rack-holdings';
import { WarehousesService } from '@/server/services/warehouses';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';

/** A ?part= that is malformed, or past the count's last part. */
const PART_MISSING_MESSAGE = 'That part of the count sheet does not exist.';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const read = await apiReadContext(req);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) {
      return signedOutAnswer(req, { error: 'unauthenticated' });
    }
    // A malformed id is a 400 before anything is read or spent (B63).
    const invalidId = invalidPathIdResponse(id, 'That cycle count id is not valid.');
    if (invalidId) return invalidId;
    // Cycle-count PDFs reveal counted qtys, variance, and notes that
    // can include WIP context (count notes often record discrepancies
    // before any adjustment is made). Restrict to the same permission
    // that gates the rest of the cycle-count UI so ungranted members
    // can't pull the report directly via URL. The pages gate on
    // cycle_counts:read (grantable read-only access — the PDF shows
    // exactly what the read-only detail page shows) with stock:adjust
    // as the write-side fallback; mirror that here. Defense-in-depth
    // against direct API calls.
    // assertPermission (vs a bare can()) keeps the org MFA floor applied
    // on both branches.
    assertPermission(
      ctx,
      can(ctx, 'cycle_counts:read') ? 'cycle_counts:read' : 'stock:adjust',
    );
    // F14: a count over 1,000 lines prints in numbered parts (?part=N). Only
    // the FORM of part is a request check, made here before the budget: a
    // malformed part spends nothing. Whether that part exists depends on the
    // lines this reader can read, so it is checked after the one get() below.
    const partValues = req.nextUrl.searchParams.getAll('part');
    const partForm =
      partValues.length > 1 ? ({ ok: false } as const) : parseCountSheetPart(partValues[0] ?? null);
    if (!partForm.ok) {
      return NextResponse.json(
        { error: 'validation_error', message: PART_MISSING_MESSAGE },
        { status: 400 },
      );
    }

    // The export budget is spent only once the caller may have this export
    // (a refused caller must not spend it or trip the abuse alert). A part of
    // a count this person already paid for in the last hour is not charged
    // again, once per part (N72: one unit per count per hour, so a count of
    // more than 40 parts prints in one sitting; export-rate-limit.ts).
    const partNumber = partForm.part ?? 1;
    const alreadyPaid = await countSheetPartAlreadyPaid(
      req,
      ctx.userId,
      ctx.organizationId,
      id,
      partNumber,
    );
    if (!alreadyPaid) {
      const limited = await exportRateLimited(req, ctx.userId, ctx.organizationId);
      if (limited) return limited;
    }

    const ccSvc = new CycleCountsService(ctx);
    const warehousesSvc = new WarehousesService(ctx);

    // The one read of the count: the header and every line this reader may
    // see under the line rule. Every total on the sheet (Lines, the number of
    // parts) is this array's length, never a figure stored on the header.
    const { header, lines } = await ccSvc.get(id);
    const isVarianceReport = header.status !== 'in_progress';

    // Product-group NAMES for whatever groups this count touches, so the sheet
    // can print "Nike Pegasus 41" over its size run instead of a uuid. Only
    // resolved when the sports module is on AND at least one line is actually
    // grouped — a non-sports count does no extra work and prints unchanged.
    const groupIds = Array.from(
      new Set(
        lines
          .map((l) => l.item?.group_id ?? null)
          .filter((v): v is string => Boolean(v)),
      ),
    );
    const groupNameById = new Map<string, string>();
    if (groupIds.length > 0 && ctx.enabledModules.has('sports')) {
      const display = await new ProductGroupsService(ctx).displayByIds(groupIds);
      for (const [gid, d] of display) groupNameById.set(gid, d.name);
    }

    const lineRows: Array<CycleCountPdfLine & { itemId: string | null }> = lines.map((l) => ({
      lineId: l.id,
      itemId: l.item_id,
      sku: l.item?.sku ?? '',
      name: l.item?.name ?? 'Unknown item',
      unitOfMeasure: l.item?.unit_of_measure ?? '',
      location: null,
      expectedQuantity: Number(l.expected_quantity) || 0,
      // Pass counted qty so the PDF can render a variance report when
      // the count is closed. The PDF component decides what to render
      // based on cycle.status.
      countedQuantity:
        l.counted_quantity == null ? null : Number(l.counted_quantity),
      // Both gated on the sports module (Task 17 review fix): groupId used to
      // be set unconditionally, so a module-off org's non-null group_id (an
      // item can carry one even after sports is disabled — the column isn't
      // cleared) still reached the PDF. groupCountSheetLines() only checks
      // `groupId` to decide whether to print group blocks at all, so it
      // printed a "Product group" header (groupName was already null) over
      // what should have been the flat, pre-sports sheet.
      groupId: ctx.enabledModules.has('sports') ? (l.item?.group_id ?? null) : null,
      groupName:
        ctx.enabledModules.has('sports') && l.item?.group_id
          ? (groupNameById.get(l.item.group_id) ?? null)
          : null,
      variantLabel: variantLabel({
        jerseyNumber: l.item?.jersey_number ?? null,
        size: l.item?.variant_size ?? null,
      }),
    }));

    // ONE total order, then the asked-for part of it (part 1 when none was
    // asked for). The range check runs against this same array, after the
    // budget and the one read: an out-of-range part has spent one unit.
    const ordered = orderCountSheetLines(
      lineRows,
      isVarianceReport ? 'variance_report' : 'count_sheet',
    );
    const part = countSheetPart(ordered, partNumber);
    if (!part) {
      const parts = countSheetPart(ordered, 1)!.parts;
      return NextResponse.json(
        {
          error: 'validation_error',
          message: `${PART_MISSING_MESSAGE} This count prints in ${parts} ${parts === 1 ? 'part' : 'parts'}.`,
        },
        { status: 400 },
      );
    }
    const partLines = part.lines;
    // A charged print of a part that exists pays for the count's other parts
    // for the hour. Written only now, after the read: an id that is not a
    // count this reader can read, or a part past the end, makes nothing free.
    if (!alreadyPaid) {
      await noteCountSheetPrinted(ctx.userId, ctx.organizationId, id, part.part, part.parts);
    }

    const criteria = parseCountFilterCriteria(
      (header as { filter_criteria?: unknown }).filter_criteria ?? null,
    );
    let warehouseName: string | null = null;
    let warehouseNameById: Map<string, string> | null = null;
    if (header.warehouse_id || criteria) {
      const warehouses = await warehousesSvc.list();
      warehouseNameById = new Map(warehouses.map((w) => [w.id, w.name]));
      warehouseName = header.warehouse_id
        ? (warehouseNameById.get(header.warehouse_id) ?? null)
        : null;
    }
    // The filter's warehouse is named by the filter's own warehouse id (the
    // name stored at start when the reader cannot see it), never by the
    // header's warehouse.
    const filterLabel = criteria
      ? countFilterLabel(criteria, (wid) => warehouseNameById?.get(wid) ?? null)
      : null;

    // The assignee's name, as the detail page reads it.
    let assigneeName: string | null = null;
    const assignedTo = (header as { assigned_to?: string | null }).assigned_to ?? null;
    if (assignedTo) {
      const { data: assignee } = await ctx.supabase
        .from('user_profiles')
        .select('full_name, email')
        .eq('id', assignedTo)
        .maybeSingle();
      const a = assignee as { full_name: string | null; email: string | null } | null;
      assigneeName = a?.full_name?.trim() || a?.email || null;
    }

    // Pull the walk-to label for each item in one shot so the counter knows
    // where to physically look: the structured rack/crate from custom_fields
    // first (books "Rack 39-B · Crate Red 5", items "Rack 38-A"), then the
    // free-text bin_location, then the site name. The site name alone (old
    // behavior) printed "Warehouse A" on every row — useless for finding the stock.
    // inventory_items already belongs to the same org via RLS.
    // This part's items only: a part never looks up another part's lines.
    const itemIds = partLines
      .map((l) => l.itemId)
      .filter((v): v is string => Boolean(v));
    const binByItem = new Map<string, string | null>();
    // BATCHED: get() now returns EVERY line (no 1000-row cap), so a
    // big-warehouse count can carry tens of thousands of item ids. A single
    // `.in('id', ids)` would both overflow the request URL (the local gateway
    // refuses past ~215 uuids, production past ~395 after ~7 s of retries)
    // AND clamp its RESULT to max_rows = 1000, silently dropping the location
    // hint for every row past #1000. fetchAllRowsByIds sends 100 ids per
    // request with at most 6 in flight (the old code fired every chunk at
    // once, hundreds of requests for a big count). Any batch error THROWS: a
    // count sheet printing without walk-to locations is a silent correctness
    // failure, so it must surface as the route's 500, never as a quietly
    // location-less printout.
    type LookupRow = {
      id: string;
      item_type: string | null;
      custom_fields: Record<string, unknown> | null;
      bin_location: string | null;
      locations: { name: string } | { name: string }[] | null;
    };
    let lookupRows: LookupRow[];
    try {
      lookupRows = await fetchAllRowsByIds<LookupRow>(
        itemIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('inventory_items')
            .select(
              'id, item_type, custom_fields, bin_location, primary_location_id, locations:locations!primary_location_id (name)',
            )
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .order('id', { ascending: true })
            .range(from, to) as unknown as PromiseLike<{
            data: LookupRow[] | null;
            error: { message: string } | null;
          }>,
      );
    } catch (err) {
      throw new ServiceError(
        'internal_error',
        `Count-sheet location lookup failed: ${rawErrorText(err)}`,
      );
    }

    // Rack/crate HOLDINGS for every item on the sheet — scoped to the
    // count's warehouse when it has one (a per-warehouse count only ever
    // walks that warehouse); an org-wide count (header.warehouse_id null)
    // passes no scope, so a holding is reported wherever it physically
    // sits. Split items (>1 holding) get the full breakdown instead of a
    // single (possibly stale/misleading) label — see countSheetLocationLabel.
    const rackHoldingsByItemId = await fetchRackHoldingsByItem(
      ctx,
      itemIds,
      header.warehouse_id,
    );

    for (const row of lookupRows) {
      const locField = row.locations;
      const loc = Array.isArray(locField) ? locField[0] : locField;
      const label = countSheetLocationLabel({
        item_type: row.item_type,
        custom_fields: row.custom_fields,
        bin_location: row.bin_location,
        primaryLocationName: loc?.name ?? null,
        rackHoldings: rackHoldingsByItemId.get(row.id),
      });
      binByItem.set(row.id, label);
    }

    const printLines: CycleCountPdfLine[] = partLines.map(({ itemId, ...l }) => ({
      ...l,
      location: (itemId && binByItem.get(itemId)) || null,
    }));

    const generatedAt = new Date();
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

    const pdf = await renderToBuffer(
      <CycleCountSheetPdf
        cycle={{
          id: header.id,
          countNumber: header.count_number ?? null,
          warehouseId: header.warehouse_id,
          scope: header.scope ?? null,
          warehouseName,
          notes: header.notes ?? null,
          startedAt: header.started_at ?? null,
          status: header.status,
          timeZone: resolveOrgTimezone((org as { timezone?: string | null } | null)?.timezone),
          filterLabel,
          assigned: assignedTo !== null,
          assigneeName,
          generatedAt: generatedAt.toISOString(),
        }}
        lines={printLines}
        part={{
          part: part.part,
          parts: part.parts,
          firstLine: part.firstLine,
          lastLine: part.lastLine,
          lineTotal: part.lineTotal,
          grouped: part.grouped,
          continuingGroupKeys: part.continuingGroupKeys,
        }}
        org={{ name: orgName, logoUrl: orgLogoUrl }}
      />,
    );

    // N84: refuse a sheet that came out with fewer pages than its rows can
    // fit on. react-pdf can put a long table on one page without an error, and
    // rows printed off the paper are rows nobody counts. The sheet is built to
    // avoid it (CC_ROWS_PER_CHUNK); this is the alarm if it ever happens
    // again (a react-pdf upgrade, a style change): the report reaches Sentry
    // through the 500 below, and no broken file is sent. The page count is a
    // floor (count-sheet-pages.ts), so a correct sheet never trips it.
    const pages = pdfPageCount(pdf);
    const minPages = countSheetMinPages(printLines.length);
    if (pages < minPages) {
      throw new ServiceError(
        'internal_error',
        `Count sheet came out with ${pages} pages for ${printLines.length} rows (at least ${minPages} needed): count ${id}, part ${part.part} of ${part.parts}`,
      );
    }

    // Block on the audit write so a render-then-process-exit (Vercel
    // can terminate the request after the response stream resolves)
    // doesn't drop the log row. audit() is best-effort internally —
    // a slow audit_logs insert can't fail this request.
    await audit(
      {
        event: 'pdf.exported',
        entityType: 'cycle_count',
        entityId: id,
        extra: {
          format: 'pdf',
          // Distinguishes a printed count sheet from a posted variance
          // report in the audit trail. Different artifact, same route.
          variant:
            header.status === 'in_progress' ? 'count_sheet' : 'variance_report',
          line_count: printLines.length,
          part: part.part,
          parts: part.parts,
        },
      },
      ctx,
    );

    const reference = formatCycleCountNumber(header.count_number);
    const base = reference ? `cycle-count-${reference}` : `cycle-count-${id.slice(0, 8)}`;
    const filename =
      part.parts > 1 ? `${base}-part-${part.part}-of-${part.parts}.pdf` : `${base}.pdf`;
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) {
      // An internal_error's public message is generic; the cause is only in
      // internalDetail, so report it or it is lost.
      if (e.code === 'internal_error') {
        void reportError(e, {
          tag: 'pdf.cycle_count',
          extra: { detail: e.internalDetail ?? null },
        });
      }
      // Every ServiceError keeps its real status (a module that is off is
      // 403, not an outage).
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: serviceErrorStatus(e.code) },
      );
    }
    // The count read rule could not read the member's own warehouse access:
    // the retryable 503 the other count routes answer, not a fault.
    if (e instanceof ForbiddenError && e.accessUnreadable) {
      return forbiddenOrInternalResponse(e, 'pdf.cycle_count', {
        accessUnreadableMessage: WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE,
      });
    }
    void reportError(e, { tag: 'pdf.cycle_count' });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
