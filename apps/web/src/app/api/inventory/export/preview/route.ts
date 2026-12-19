import { NextResponse, type NextRequest } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { getActiveWarehouseFilterFor } from '@/lib/warehouse-filter';
import { countRowsWithImages } from '@/lib/exports/export-images';
import { EXPORT_FORBIDDEN_COPY, EXPORT_READ_FORBIDDEN_COPY } from '@/lib/exports/export-refusal';
import { inventoryExportPreviewRequestSchema } from '@/lib/exports/export-request';
import {
  buildInventoryExportSourceRows,
  type InventoryExportFilters,
} from '@/lib/inventory-export';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import type { ItemListSort } from '@/server/services/inventory';

import { can } from '@stockpilot/core';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * Export PREVIEW: sample rows and readiness counts for the export builder.
 *
 * It generates no file. The dialog fetches this ONCE per scope/filter change
 * and formats the sample locally through the field registry, so toggling a
 * field or dragging a column re-renders the preview with zero requests.
 *
 * Its own rate-limit key, deliberately: the export budget is 40/hour and
 * fail-closed because generating a PDF is expensive. A preview is one list
 * query, and charging it to the same budget would let a user lock themselves
 * out of exporting by opening the dialog a few times.
 */
const EXPORT_PREVIEW_LIMIT = 10;

export async function POST(request: NextRequest) {
  try {
    const read = await apiReadContext(request, 'read');
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) return signedOutAnswer(request, { error: 'unauthenticated' });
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
    const rl = await checkRateLimit(`export-preview:${ctx.userId}`, 120, 60 * 60 * 1000, 'open');
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', message: 'Too many preview requests — please wait a moment.' },
        { status: 429 },
      );
    }

    const json = await request.json().catch(() => null);
    // The export's own schema (scope, item type, ids, filters): the preview
    // accepts and refuses exactly the selection the export does.
    const parsed = inventoryExportPreviewRequestSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'validation_error',
          message: parsed.error.issues[0]?.message ?? 'Invalid request',
        },
        { status: 400 },
      );
    }
    const { scope, itemType, ids } = parsed.data;
    if (scope === 'selected' && (!ids || ids.length === 0)) {
      return NextResponse.json(
        { error: 'validation_error', message: 'Select at least one item to preview.' },
        { status: 400 },
      );
    }

    const filters: InventoryExportFilters | undefined =
      scope === 'filtered'
        ? {
            q: parsed.data.filters?.q,
            status: parsed.data.filters?.status,
            stock: parsed.data.filters?.stock ?? null,
            expected: parsed.data.filters?.expected,
            sort: parsed.data.filters?.sort as ItemListSort | undefined,
            categoryIds: parsed.data.filters?.categoryIds,
            locationIds: parsed.data.filters?.locationIds,
            charterIds: parsed.data.filters?.charterIds,
            warehouseId: await getActiveWarehouseFilterFor(ctx),
          }
        : // A selection is written in the sort the list was showing; nothing else
          // of the view applies to it (the ids are the filter).
          scope === 'selected' && parsed.data.filters?.sort
          ? { sort: parsed.data.filters.sort as ItemListSort }
          : undefined;

    const result = await buildInventoryExportSourceRows(ctx, { scope, itemType, ids, filters });

    const withIsbn = result.rows.filter((r) => r.isbn.length > 0).length;
    // Presence only — no signing, no Storage round trip. null = the check
    // failed; the dialog says so instead of claiming nothing has a cover.
    const withImage = await countRowsWithImages(
      ctx,
      result.rows.map((r) => r.id),
    );

    return NextResponse.json(
      {
        total: result.total,
        truncated: result.truncated,
        slug: result.slug,
        // The sample never carries image data: a preview must not mint signed
        // URLs, and the dialog draws a neutral placeholder for the image cell.
        sampleRows: result.rows.slice(0, EXPORT_PREVIEW_LIMIT).map((r) => ({ ...r, image: null })),
        readiness: {
          rows: result.rows.length,
          withIsbn,
          missingIsbn: result.rows.length - withIsbn,
          withImage,
          missingImage: withImage === null ? null : result.rows.length - withImage,
        },
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    return serviceErrorResponse(e, 'inventory.export.preview');
  }
}
