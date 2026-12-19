import { unstable_rethrow } from 'next/navigation';
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { apiReadContext } from '@/server/lib/api-read-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { csvFilename, csvRow } from '@/lib/csv';
import { reportError } from '@/lib/error-reporter';
import { streamCsvPages } from '@/lib/exports/csv-stream';
import { EXPORT_CSV_ROW_LIMIT, EXPORT_DEADLINE_MS } from '@/lib/exports/export-limits';
import { auditInventoryExport } from '@/lib/exports/inventory-export-audit';
import { EXPORT_FORBIDDEN_COPY, EXPORT_READ_FORBIDDEN_COPY } from '@/lib/exports/export-refusal';
import {
  openLegacyInventoryCsvRead,
  type InventoryExportFilters,
} from '@/lib/inventory-export';
import { getActiveWarehouseFilterFor } from '@/lib/warehouse-filter';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { type ItemListSort } from '@/server/services/inventory';

import { can } from '@stockpilot/core';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A large export is read and sent page by page, and the time it takes counts
// against this budget. (api/inventory is not under a vercel.json functions
// glob, so set the budget inline.)
export const maxDuration = 300;

const VALID_SORTS = new Set<ItemListSort>([
  'updated_desc',
  'updated_asc',
  'name_asc',
  'name_desc',
  'sku_asc',
  'sku_desc',
  'qty_desc',
  'qty_asc',
  'created_desc',
  'created_asc',
]);

// SP-119b: a browser gets its warehouse from the dashboard selector cookie,
// but a non-browser caller (the AI `exportInventory` tool, a bookmarked link,
// a script) has no cookie to set — so a caller that had narrowed its own count
// to one warehouse could only link a CSV covering the whole org, labelling an
// all-warehouse file "413 items". An explicit `?warehouseId=` closes that gap.
// This is a VIEW filter only: it can narrow but never widen, because
// InventoryService.list() forces warehouse-scoped users onto their assigned
// warehouses regardless of what the query string says, and RLS keeps the org
// boundary. Validated as a uuid so a typo REFUSES (400) instead of silently
// degrading to "every warehouse" — a silent fallback here is the same lie the
// finding was about.
const warehouseIdSchema = z.string().uuid();

const VALID_STATUS = new Set(['active', 'archived', 'discontinued', 'all']);
const VALID_TYPES = new Set(['product', 'book', 'asset', 'consumable', 'all']);

// CSV formula-injection escaping happens inside toCsv() now. Every
// string cell across every CSV export gets the guard automatically;
// callers no longer need to remember.

export async function GET(request: Request) {
  try {
    const read = await apiReadContext(request);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) {
      return signedOutAnswer(request, { error: 'unauthenticated' });
    }
    if (!can(ctx, 'items:export')) {
      // Words with the code (B68): the export dialog and a link opened in the
      // browser say which permission to ask for, never "forbidden" alone.
      return NextResponse.json(
        { error: 'forbidden', message: EXPORT_FORBIDDEN_COPY },
        { status: 403 },
      );
    }
    // And the Items page's own permission: the export is that page's list.
    if (!can(ctx, 'items:read')) {
      return NextResponse.json(
        { error: 'forbidden', message: EXPORT_READ_FORBIDDEN_COPY },
        { status: 403 },
      );
    }

    const url = new URL(request.url);
    const params = url.searchParams;

    // Absent OR empty means "no explicit filter" (fall back to the cookie);
    // present-but-malformed is an error, never a silent whole-org export.
    const rawWarehouseId = params.get('warehouseId')?.trim() || null;
    if (rawWarehouseId !== null && !warehouseIdSchema.safeParse(rawWarehouseId).success) {
      return NextResponse.json({ error: 'invalid_warehouse_id' }, { status: 400 });
    }
    // The export budget is spent only once the caller may have this export
    // (a refused caller must not spend it or trip the abuse alert).
    const limited = await exportRateLimited(request, ctx.userId, ctx.organizationId);
    if (limited) return limited;

    const scope = params.get('scope') === 'all' ? 'all' : 'filtered';
    const rawType = params.get('type') ?? '';
    const itemType = (
      VALID_TYPES.has(rawType) ? rawType : 'all'
    ) as 'product' | 'book' | 'asset' | 'consumable' | 'all';

    // For scope=all we ignore q/status/stock/sort/cat/loc, but we keep
    // itemType so the books-tab "Export all" doesn't dump products.
    const filters: InventoryExportFilters | undefined =
      scope === 'filtered'
        ? {
            q: params.get('q') ?? undefined,
            status: VALID_STATUS.has(params.get('status') ?? '')
              ? (params.get('status') as 'active' | 'archived' | 'discontinued' | 'all')
              : 'active',
            stock:
              params.get('stock') === 'low'
                ? 'low'
                : params.get('stock') === 'out'
                  ? 'out'
                  : null,
            // Mig 0277: forward the page's ?expected=1 so exporting the
            // Expected chip view exports the flagged rows it shows.
            expected: params.get('expected') === '1',
            sort: VALID_SORTS.has(params.get('sort') as ItemListSort)
              ? (params.get('sort') as ItemListSort)
              : 'updated_desc',
            categoryIds: params.getAll('cat').filter(Boolean),
            locationIds: params.getAll('loc').filter(Boolean),
            // Explicit param wins; otherwise the dashboard selector cookie
            // (Bearer/tool callers carry no cookies, so that resolves null).
            warehouseId: rawWarehouseId ?? (await getActiveWarehouseFilterFor(ctx)),
          }
        : undefined;

    // The first page is read before any byte, so a failure on it is an
    // ordinary answer with a status. Every page is read with the member's own
    // client; the file holds EXPORT_CSV_ROW_LIMIT rows at most.
    const startedAt = Date.now();
    const csv = await openLegacyInventoryCsvRead(ctx, { scope, itemType, filters });
    await auditInventoryExport(ctx, {
      format: 'csv',
      scope,
      itemType,
      matched: csv.total,
      limitApplies: csv.total > EXPORT_CSV_ROW_LIMIT,
      fieldCount: csv.headers.length,
    });
    const headers = [...csv.headers];
    const body = streamCsvPages({
      headerLine: headers.join(','),
      rowLine: (row) => csvRow(headers, row),
      firstPage: csv.firstPage,
      readPage: csv.readPage,
      total: csv.total,
      limit: EXPORT_CSV_ROW_LIMIT,
      deadlineAt: startedAt + EXPORT_DEADLINE_MS,
      signal: request.signal,
      onFailure: (error, written) =>
        void reportError(error, {
          tag: 'inventory.export-csv.stream',
          level: 'warning',
          extra: { written, matched: csv.total },
        }),
    });

    const suffix = scope === 'all' ? 'all' : 'filtered';
    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${csvFilename(csv.slug, suffix)}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    // redirect()/notFound() throw marker errors — hand them back to Next
    // so a signed-out session gets its 307 to /signin instead of a JSON
    // 500 (and no false alert).
    unstable_rethrow(e);
    // A refusal keeps its code, its words and its own status (a 500 tells an
    // HTTP client "transient, retry me"); a fault is reported and answered
    // with the fixed sentence.
    return serviceErrorResponse(e, 'inventory.export-csv');
  }
}
