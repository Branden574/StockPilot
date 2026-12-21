import 'server-only';

import { Readable } from 'node:stream';

import { renderToStream } from '@react-pdf/renderer';

import { resolveOrgTimezone } from '@stockpilot/core';

import { humanizeChargeType } from '@/lib/po-imports/charges';
import { prefetchPdfLogo } from '@/lib/pdf/image-prefetch';
import {
  PurchaseOrderPdf,
  type PoPdfBillToCharter,
  type PoPdfCharge,
  type PoPdfLine,
  type PoPdfReceipt,
  type PoPdfReceiptLine,
} from '@/lib/pdf/po';
import type { ServiceContext } from '@/server/services/context';
import { fetchAllRowsKeyset } from '@/server/services/lib/keyset-rows';
import { PAGE_SIZE } from '@/server/services/lib/paginate';
import { InventoryService } from '@/server/services/inventory';
import { LocationsService } from '@/server/services/locations';
import type { PurchaseOrdersService } from '@/server/services/purchase-orders';
import { ReceivingService } from '@/server/services/receiving';
import { SuppliersService } from '@/server/services/suppliers';
import { WarehousesService } from '@/server/services/warehouses';

/** What PurchaseOrdersService.get() answers for the purchase order. */
export type LoadedPurchaseOrder = Awaited<ReturnType<PurchaseOrdersService['get']>>;

/**
 * The purchase order PDF: the ONE builder, used by the PDF route
 * (/api/purchase-orders/[id]/pdf) and by the attachments zip
 * (/api/purchase-orders/[id]/attachments.zip), so the zip's copy is the same
 * document and is built in the caller's own request with the caller's own
 * context.
 *
 * The caller has already authenticated, checked purchase_orders:read, spent
 * the export budget and read the purchase order with
 * PurchaseOrdersService.get() (which checks the caller may read it); `loaded`
 * is that answer. Every further read here goes through the same context.
 * Neither audit nor response headers happen here: each route does its own.
 */
export async function renderPurchaseOrderPdf(
  ctx: ServiceContext,
  id: string,
  { po, lines }: LoadedPurchaseOrder,
): Promise<NodeJS.ReadableStream> {
  const inventorySvc = new InventoryService(ctx);
  const suppliersSvc = new SuppliersService(ctx);
  const locationsSvc = new LocationsService(ctx);
  const warehousesSvc = new WarehousesService(ctx);

  // Hydrate item names + SKUs only for the lines on this PO. includeDeleted:
  // a since-deleted item must still print its name on this historical PO.
  const itemIds = lines
    .map((l) => l.item_id as string | null)
    .filter((v): v is string => Boolean(v));
  const referencedItems = await inventorySvc.byIds(itemIds, { includeDeleted: true });
  const itemsById = new Map(referencedItems.map((i) => [i.id, i]));

  const lineRows: PoPdfLine[] = lines.map((l) => {
    const item = itemsById.get(l.item_id as string);
    return {
      sku: item?.sku ?? '',
      name: item?.name ?? 'Unknown item',
      quantityOrdered: Number(l.quantity_ordered) || 0,
      quantityReceived: Number(l.quantity_received) || 0,
      unitCost: Number(l.unit_cost) || 0,
      lineTotal: Number(l.line_total) || 0,
    };
  });

  // Financial-only charges (tax/freight/service/fee/discount) → line rows on
  // the PDF. Org-scoped via RLS; ordered as captured (sort_order, then id).
  // Every charge, page by page (keyset on id: the data API cuts one read at
  // 1,000 rows). A failed read fails the PDF: a document that left its charges
  // off would print a total its lines do not add up to, with nothing to say so.
  const chargeData = await fetchAllRowsKeyset<{
    id: string;
    label: string | null;
    charge_type: string | null;
    quantity: number | null;
    unit_cost: number | null;
    amount: number | null;
    sort_order: number | null;
  }>(
    'id',
    (after) => {
      const q = ctx.supabase
        .from('purchase_order_charges')
        .select('id, label, charge_type, quantity, unit_cost, amount, sort_order')
        .eq('organization_id', ctx.organizationId) // defense-in-depth: match the PO header/line queries, don't lean on RLS alone
        .eq('purchase_order_id', id);
      return (after === null ? q : q.gt('id', after)).order('id', { ascending: true }).limit(PAGE_SIZE);
    },
    'purchase_order_charges',
  );
  const chargeRows: PoPdfCharge[] = [...chargeData]
    .sort((x, y) => (x.sort_order ?? 0) - (y.sort_order ?? 0) || (x.id < y.id ? -1 : 1))
    .map((c) => ({
      label:
        (c.label ?? '').trim() || humanizeChargeType(c.charge_type ?? 'other'),
      quantity: c.quantity != null ? Number(c.quantity) : null,
      unitCost: c.unit_cost != null ? Number(c.unit_cost) : null,
      amount: Number(c.amount) || 0,
    }));

  // Receiving history → receipts table on the PDF. Best-effort: if the
  // receiving module is disabled (or the lookup errors) we still render the
  // PO without a receipts section rather than failing the whole export.
  let receiptRows: PoPdfReceipt[] = [];
  try {
    const receivingSvc = new ReceivingService(ctx);
    const { receipts, lines: receiptLines } = await receivingSvc.listForPurchaseOrder(id);

    // A receipt line's item can be MISSING from itemsById: that map is built
    // from the PO's CURRENT lines, and a line whose item was swapped or
    // removed after receiving still names the item it actually received.
    // Hydrate the gap (includeDeleted, same as the PO lines above) so the
    // breakdown never prints "Unknown item" for stock somebody signed for.
    const missingItemIds = [
      ...new Set(
        receiptLines.map((rl) => rl.item_id).filter((iid) => iid && !itemsById.has(iid)),
      ),
    ];
    if (missingItemIds.length > 0) {
      const extra = await inventorySvc.byIds(missingItemIds, { includeDeleted: true });
      for (const it of extra) itemsById.set(it.id, it);
    }

    const totalsByReceipt = new Map<string, { accepted: number; rejected: number }>();
    const linesByReceipt = new Map<string, PoPdfReceiptLine[]>();
    for (const rl of receiptLines) {
      const accepted = Number(rl.qty_accepted_base) || 0;
      const rejected = Number(rl.qty_rejected_base) || 0;
      const t = totalsByReceipt.get(rl.receipt_id) ?? { accepted: 0, rejected: 0 };
      t.accepted += accepted;
      t.rejected += rejected;
      totalsByReceipt.set(rl.receipt_id, t);
      // The itemized breakdown (owner ask 2026-08-20): WHAT each receipt
      // covered, not only how much. An all-zero line is a PO line that was on
      // the receiving screen but had nothing arrive — noise on a printout, so
      // it is dropped here rather than asking the template to reason about it.
      if (accepted === 0 && rejected === 0) continue;
      const item = itemsById.get(rl.item_id);
      const arr = linesByReceipt.get(rl.receipt_id) ?? [];
      arr.push({
        sku: item?.sku ?? '',
        name: item?.name ?? 'Unknown item',
        accepted,
        rejected,
      });
      linesByReceipt.set(rl.receipt_id, arr);
    }
    // Oldest-first reads naturally as a chronological receiving log
    // (the service returns newest-first).
    receiptRows = [...receipts]
      .reverse()
      .map((r) => {
        const t = totalsByReceipt.get(r.id) ?? { accepted: 0, rejected: 0 };
        return {
          receiptNumber: r.receipt_number,
          receivedAt: r.received_at ?? null,
          receivedByName: r.received_by_name ?? null,
          status: r.status,
          totalAccepted: t.accepted,
          totalRejected: t.rejected,
          // Name order, not insertion order: receipt lines arrive in DB row
          // order, which is meaningless on paper.
          lines: (linesByReceipt.get(r.id) ?? []).sort((a, b) =>
            a.name.localeCompare(b.name),
          ),
        };
      });
  } catch {
    receiptRows = [];
  }

  // Supplier info — list() is fine; orgs typically have a small
  // supplier set and the data is already cached in the dashboard.
  const supplierId = (po as { supplier_id?: string | null }).supplier_id ?? null;
  let supplier:
    | {
        name: string;
        contactName: string | null;
        email: string | null;
        phone: string | null;
        website: string | null;
      }
    | null = null;
  if (supplierId) {
    const all = await suppliersSvc.listForLookups();
    const found = all.find((s) => (s.id as string) === supplierId);
    if (found) {
      supplier = {
        name: (found.name as string) ?? '',
        contactName: (found.contact_name as string | null) ?? null,
        email: (found.email as string | null) ?? null,
        phone: (found.phone as string | null) ?? null,
        website: (found.website as string | null) ?? null,
      };
    }
  }

  // Destination location → warehouse name. Both lookups are tiny.
  const destLocId =
    (po as { destination_location_id?: string | null }).destination_location_id ?? null;
  let destination: { warehouseName: string | null; locationName: string | null } | null = null;
  if (destLocId) {
    const [locations, warehouses] = await Promise.all([
      locationsSvc.list(),
      warehousesSvc.list(),
    ]);
    const loc = locations.find((l) => (l.id as string) === destLocId);
    const whId = (loc as { warehouse_id?: string | null } | undefined)?.warehouse_id ?? null;
    const wh = whId ? warehouses.find((w) => w.id === whId) : null;
    destination = {
      warehouseName: wh?.name ?? null,
      locationName: (loc?.name as string | null) ?? null,
    };
  }

  // Org branding — name + logo + PO terms. Best-effort; if the row is
  // missing we still render with placeholders rather than blowing up.
  const { data: org } = await ctx.supabase
    .from('organizations')
    .select('name, logo_url, po_terms, timezone')
    .eq('id', ctx.organizationId)
    .maybeSingle();
  const orgName = ((org as { name?: string | null })?.name ?? 'StockPilot') || 'StockPilot';
  // The logo as bytes, never the stored URL (prefetchPdfLogo): react-pdf
  // fetches a URL, or reads a path, itself, and an org admin can store any
  // value in logo_url.
  const orgLogoUrl = await prefetchPdfLogo((org as { logo_url?: string | null })?.logo_url);
  const orgPoTerms = ((org as { po_terms?: string | null })?.po_terms ?? null) || null;
  const orgTimeZone = resolveOrgTimezone((org as { timezone?: string | null } | null)?.timezone);

  // Bill-to charter → "Bill to" block. Org-scoped fetch by the PO's
  // charter_id; a since-archived charter still prints on this historical PO.
  // Best-effort: a missing/errored charter just omits the block.
  const billToCharterId = (po as { charter_id?: string | null }).charter_id ?? null;
  let billToCharter: PoPdfBillToCharter | null = null;
  if (billToCharterId) {
    const { data: charter } = await ctx.supabase
      .from('charters')
      .select('name, code, address, contact_name, contact_email, contact_phone')
      .eq('organization_id', ctx.organizationId)
      .eq('id', billToCharterId)
      .maybeSingle();
    if (charter) {
      const addr = (charter as { address?: Record<string, string> | null }).address ?? null;
      // Compose mailing lines from the structured jsonb, dropping blanks.
      // "City, Region PostalCode" on one line; street + country on their own.
      const regionZip = [(addr?.region ?? '').trim(), (addr?.postalCode ?? '').trim()]
        .filter(Boolean)
        .join(' ');
      const cityRegionZip = [(addr?.city ?? '').trim(), regionZip].filter(Boolean).join(', ');
      const addressLines = [
        (addr?.line1 ?? '').trim(),
        (addr?.line2 ?? '').trim(),
        cityRegionZip,
        (addr?.country ?? '').trim(),
      ].filter(Boolean);
      billToCharter = {
        name: ((charter as { name?: string | null }).name ?? '') || '',
        code: ((charter as { code?: string | null }).code ?? null) || null,
        addressLines,
        contactName: ((charter as { contact_name?: string | null }).contact_name ?? null) || null,
        contactEmail: ((charter as { contact_email?: string | null }).contact_email ?? null) || null,
        contactPhone: ((charter as { contact_phone?: string | null }).contact_phone ?? null) || null,
      };
    }
  }

  return renderToStream(
    <PurchaseOrderPdf
      po={{
        poNumber: (po as { po_number?: string }).po_number ?? '',
        status: (po as { status?: string }).status ?? '',
        notes: ((po as { notes?: string | null }).notes ?? null) || null,
        expectedAt: ((po as { expected_at?: string | null }).expected_at ?? null) || null,
        createdAt: ((po as { created_at?: string | null }).created_at ?? null) || null,
        subtotal: Number((po as { subtotal?: number }).subtotal) || 0,
        total: Number((po as { total?: number }).total) || 0,
      }}
      lines={lineRows}
      charges={chargeRows}
      org={{ name: orgName, logoUrl: orgLogoUrl, poTerms: orgPoTerms }}
      supplier={supplier}
      destination={destination}
      receipts={receiptRows}
      billToCharter={billToCharter}
      timeZone={orgTimeZone}
    />,
  );
}

/** renderPurchaseOrderPdf, collected into bytes (for the zip). */
export async function renderPurchaseOrderPdfBytes(
  ctx: ServiceContext,
  id: string,
  loaded: LoadedPurchaseOrder,
): Promise<Uint8Array> {
  const stream = await renderPurchaseOrderPdf(ctx, id, loaded);
  const chunks: Buffer[] = [];
  for await (const chunk of stream as Readable) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array));
  }
  return new Uint8Array(Buffer.concat(chunks));
}
