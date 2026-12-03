import { NextResponse } from 'next/server';

import { poMatchesSearch } from '@/lib/purchase-orders/list-search';
import { isPoTab, statusesForTab } from '@/lib/purchase-orders/tabs';

import { apiReadContext } from '@/server/lib/api-read-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { reportError } from '@/lib/error-reporter';
import { ServiceError, serviceErrorStatus } from '@/server/services/context';
import { csvFilename, toCsv } from '@/lib/csv';
import { PurchaseOrdersService } from '@/server/services/purchase-orders';
import { SuppliersService } from '@/server/services/suppliers';

import { can } from '@stockpilot/core';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';


const HEADERS = [
  'po_number',
  'supplier',
  'status',
  'placed_at',
  'expected_at',
  'lines',
  'total',
  'created_at',
] as const;

type PoRow = {
  id: string;
  po_number: string;
  status: string;
  supplier_id: string | null;
  expected_at: string | null;
  ordered_at: string | null;
  total: number;
  created_at: string;
  line_count: number;
};

export async function GET(request: Request) {
  try {
    const read = await apiReadContext(request);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) {
      return signedOutAnswer(request, { error: 'unauthenticated' });
    }
    // Same read gate the service enforces on the detail path. Org-scope +
    // warehouse-scope are additionally enforced inside the service.
    if (!can(ctx, 'purchase_orders:read')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    // The export budget is spent only once the caller may have this export
    // (a refused caller must not spend it or trip the abuse alert).
    const limited = await exportRateLimited(request, ctx.userId, ctx.organizationId);
    if (limited) return limited;

    const params = new URL(request.url).searchParams;
    const tab = params.get('status') ?? 'all';
    const q = (params.get('q') ?? '').trim().toLowerCase();
    // The active warehouse view-filter is passed from the page as a query param.
    // We must NOT call getActiveWarehouseFilter() here: it resolves the session
    // via requireOrgContext(), which throws NEXT_REDIRECT in /api/** routes
    // (those headers aren't set) — turning a valid export into a 500. The
    // service still RLS-scopes to the user's readable warehouses regardless.
    const warehouseFilter = params.get('warehouse') || undefined;
    const poSvc = new PurchaseOrdersService(ctx);
    const supplierSvc = new SuppliersService(ctx);

    // The Overdue view (?status=overdue, small fixes slice 8) exports what it
    // lists: the dashboard count's own filter (listOverdue), for the same
    // warehouse. Until 2026-10-11 the export knew only the status tabs.
    const [rawPos, suppliers] = await Promise.all([
      tab === 'overdue'
        ? poSvc.listOverdue({ warehouseId: warehouseFilter }).then((overdue) => overdue.rows)
        : poSvc.list({ warehouseId: warehouseFilter }),
      supplierSvc.listForLookups(),
    ]);
    const pos = rawPos as unknown as PoRow[];
    const supplierMap = new Map(suppliers.map((s) => [s.id as string, s.name as string]));
    const supplierName = (id: string | null) => (id ? (supplierMap.get(id) ?? '') : '');

    // Same tab → status mapping as the list page (shared lib, not a local
    // copy — a drifting copy shipped 'All exports cancelled' after the page
    // made All = non-cancelled, owner request 2026-07-16). 'all' now excludes
    // cancelled in BOTH the view and the export. The search is the list's
    // (lib/purchase-orders/list-search.ts): a supplier the list does not name
    // reads "—" there, as it does on the list.
    const statuses = isPoTab(tab) ? statusesForTab(tab) : statusesForTab('all');
    const listName = (id: string | null) => (id ? (supplierMap.get(id) ?? '—') : '—');
    const filtered = pos.filter((p) => {
      if (statuses && !statuses.includes(p.status)) return false;
      return poMatchesSearch(p, q, listName);
    });

    const rows = filtered.map((p) => ({
      po_number: p.po_number,
      supplier: supplierName(p.supplier_id),
      status: p.status,
      placed_at: p.status === 'draft' ? '' : (p.ordered_at ?? p.created_at),
      expected_at: p.expected_at ?? '',
      lines: p.line_count,
      total: p.total,
      created_at: p.created_at,
    }));

    const csv = toCsv([...HEADERS], rows);
    // The file is named by a list view only when `tab` is one (any other
    // value exported All above), so the name is always server-made text.
    const fileTab = isPoTab(tab) && tab !== 'all' ? tab : undefined;
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${csvFilename('purchase-orders', fileTab)}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    // A ServiceError keeps its real status (it used to be a 500
    // export_failed for every error, a refusal included).
    if (error instanceof ServiceError) {
      if (error.code === 'internal_error') {
        void reportError(error, {
          tag: 'purchase-orders.export-csv',
          extra: { detail: error.internalDetail ?? null },
        });
      }
      return NextResponse.json(
        { error: error.code, message: error.message },
        { status: serviceErrorStatus(error.code) },
      );
    }
    void reportError(error, { tag: 'purchase-orders.export-csv' });
    return NextResponse.json({ error: 'export_failed' }, { status: 500 });
  }
}
