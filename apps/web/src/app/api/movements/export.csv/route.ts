import { NextResponse } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { csvFilename, toCsv } from '@/lib/csv';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { reportError } from '@/lib/error-reporter';
import {
  parseFromDateParam,
  parseMovementTypeParam,
  parseToDateParam,
} from '@/lib/movements-filters';
import { MOVEMENTS_EXPORT_ROW_CAP } from '@/lib/movements-export-limit';
import { getCachedOrgDashboardRow } from '@/lib/dashboard/cached-org';
import { getActiveWarehouseFilterFor } from '@/lib/warehouse-filter';
import { ServiceError, serviceErrorStatus } from '@/server/services/context';
import { MovementsService } from '@/server/services/movements';

import { can } from '@stockpilot/core';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Movement history export can be very large. (api/movements is not under a
// vercel.json functions glob, so set the budget inline.)
export const maxDuration = 60;

const ROW_CAP = MOVEMENTS_EXPORT_ROW_CAP;

const HEADERS = [
  'date',
  'item_sku',
  'item_name',
  'movement_type',
  'quantity_change',
  'previous_quantity',
  'new_quantity',
  'from_location',
  'to_location',
  'reference_type',
  'reference_id',
  'reason',
  'notes',
  'actor_email',
] as const;

export async function GET(request: Request) {
  try {
    const read = await apiReadContext(request);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) {
      return signedOutAnswer(request, { error: 'unauthenticated' });
    }
    // Same gate as the Movements page (requireOrgContext + can(...) there) —
    // a viewer/staff member who can't see the org-wide ledger on screen must
    // not be able to pull it via export either. Org-scope + RLS are
    // additionally enforced inside MovementsService via the user-authed
    // client + explicit organization_id filter (never admin/service-role).
    if (!can(ctx, 'activity_logs:read')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    // The export budget is spent only once the caller may have this export
    // (a refused caller must not spend it or trip the abuse alert).
    const limited = await exportRateLimited(request, ctx.userId, ctx.organizationId);
    if (limited) return limited;

    const params = new URL(request.url).searchParams;
    const search = params.get('q') ?? undefined;
    const type = parseMovementTypeParam(params.get('type'));
    // Same warehouse-filter cookie the page reads — resolved server-side so
    // the export can't be pointed at a warehouse the caller doesn't have via
    // a forged query param. MUST be the ctx-accepting variant: the zero-arg
    // getActiveWarehouseFilter() resolves auth via requireOrgContext(), which
    // throws NEXT_REDIRECT in route handlers (this 500'd in prod, 2026-07-15).
    // The org's own zone cuts the From/To days, exactly as on the page. No
    // row, a blank zone or a failed read leaves it undefined: UTC, as before.
    const [warehouseFilter, orgRow] = await Promise.all([
      getActiveWarehouseFilterFor(ctx),
      getCachedOrgDashboardRow(ctx.organizationId).catch(() => null),
    ]);
    const warehouseId = warehouseFilter ?? undefined;
    const since = parseFromDateParam(params.get('from'), orgRow?.timezone);
    const until = parseToDateParam(params.get('to'), orgRow?.timezone);

    const { rows, total } = await new MovementsService(ctx).exportRows({
      warehouseId,
      search,
      types: type ? [type] : undefined,
      since,
      until,
      cap: ROW_CAP,
    });

    const csvRows = rows.map((r) => ({
      date: r.createdAt,
      item_sku: r.itemSku ?? '',
      item_name: r.itemName ?? '',
      movement_type: r.movementType,
      quantity_change: r.quantityChange,
      previous_quantity: r.previousQuantity,
      new_quantity: r.newQuantity,
      from_location: r.fromLocation ?? '',
      to_location: r.toLocation ?? '',
      reference_type: r.referenceType ?? '',
      reference_id: r.referenceId ?? '',
      reason: r.reason ?? '',
      notes: r.notes ?? '',
      actor_email: r.actorEmail ?? '',
    }));

    let body = toCsv([...HEADERS], csvRows);
    // Report what was ACTUALLY returned, not the intended ROW_CAP — mirrors
    // orders/export.csv's truncation sentinel.
    if (total > rows.length) {
      body += `\n# truncated: exported ${rows.length} of ${total} rows`;
    }

    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${csvFilename('movements')}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) {
      // Every ServiceError keeps its real status (serviceErrorStatus): a
      // permanent refusal is not an outage. An internal_error's public
      // message is already generic; its cause is reported.
      if (e.code === 'internal_error') {
        void reportError(e, { tag: 'movements.export-csv', extra: { detail: e.internalDetail ?? null } });
      }
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: serviceErrorStatus(e.code) },
      );
    }
    void reportError(e, { tag: 'movements.export-csv' });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
