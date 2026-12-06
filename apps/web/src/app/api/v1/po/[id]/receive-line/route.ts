import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { isUuid } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { apiContextGate } from '@/server/lib/api-context-gate';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import { refusalReasonDetails } from '@/server/lib/refusal-reason';
import { revalidateInventoryList } from '@/server/loaders/inventory-list';
import { ReceivingService } from '@/server/services/receiving';
import { ServiceError, type ServiceContext } from '@/server/services/context';
import { assertCanPostReceipt } from '@/server/services/lib/receipt-post-rule';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  itemId: z.string().uuid(),
  qty: z.coerce.number().positive().max(1_000_000),
  warehouseId: z.string().uuid().optional(),
  idempotencyKey: z.string().uuid(),
});

/**
 * Mobile scan-to-receive helper. The web flow uses rich multi-line
 * receipts; mobile scans one box at a time, so this endpoint:
 *
 *   • takes { itemId, qty, idempotencyKey }
 *   • finds the matching open purchase_order_items line for the item
 *   • posts a single-line receipt against it via the existing
 *     ReceivingService (full audit, full stock movement)
 *
 * Idempotency-key is honored end-to-end — same key + same payload
 * returns the same receipt; same key + different payload errors. Mobile
 * uses its local pending_actions row id as the key so retries on flaky
 * network never double-receive. A key that already names a receipt of this
 * purchase order is answered from that receipt: its own line and unit cost
 * are sent again, with no second line pick and no closed-order check (the
 * first post may have closed the order), and post_receipt_v2 returns the
 * stored receipt for the same request or refuses another one.
 *
 * `remainingAfter` is read from the line after the receipt (ordered minus
 * received), so a retry answers what the line holds, never a count taken
 * before the call less the quantity again. null when that read fails (the
 * receipt stands).
 *
 * If the item isn't on this PO, returns 404 with `code: 'not_on_po'` so
 * the mobile client can surface the "Add as new line" toast action.
 *
 * OVER-RECEIPT IS ALLOWED (migration 0285, owner decision 2026-07-21):
 * vendors over-ship, so receiving more than was ordered is a legitimate
 * outcome and `remainingAfter` may come back NEGATIVE ("N over"). This
 * endpoint must not reinstate a remaining-qty refusal — see the note at the
 * line-selection block.
 *
 * NOTE ON REACHABILITY: nothing in the shipped mobile app enqueues
 * `receive_po_line` today (the PO screen posts post_receipt_v2 directly);
 * apps/mobile/src/lib/sync.ts has the drain-side branch waiting for the
 * offline receive flow to be wired up. The route is kept — and kept correct —
 * as the Bearer twin that wiring will use.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // First, before anything else: a context that could not be built because
  // the caller's access could not be checked answers the 503 the phone may
  // send again (server/lib/api-context-gate.ts).
  const gate = await apiContextGate(req);
  if ('response' in gate) return gate.response;
  const ctx = gate.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  const { id: poId } = await params;
  if (!isUuid(poId)) {
    return NextResponse.json({ error: 'invalid_po_id' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'validation_error' },
      { status: 400 },
    );
  }
  const { itemId, qty, idempotencyKey } = parsed.data;

  // The module and the rule the receipt needs (ReceivingService postReceipt
  // asks the same assertCanPostReceipt), before the order is read.
  try {
    assertCanPostReceipt(ctx);
  } catch (e) {
    return refusedBeforeTheOrder(e, ctx.organizationId);
  }

  const { data: po, error: poErr } = await ctx.supabase
    .from('purchase_orders')
    .select('id, status, destination_location_id, supplier_id')
    .eq('organization_id', ctx.organizationId)
    .eq('id', poId)
    .maybeSingle();
  if (poErr) {
    void reportError(new Error(poErr.message), {
      tag: 'po.receive-line.lookup_po',
      organizationId: ctx.organizationId,
    });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
  if (!po) return NextResponse.json({ error: 'po_not_found' }, { status: 404 });

  // A retry: this key already names a receipt of this purchase order, of
  // this item on one line. A key that names a receipt of other lines is
  // another request: it takes the path below, and post_receipt_v2 refuses it
  // as one (the stored request differs), or the order's state answers first.
  const prior = await receiptForKey(ctx, poId, idempotencyKey);
  if (prior === 'read_failed') {
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
  const priorLine = prior !== null && prior.lines.length === 1 ? prior.lines[0] : undefined;
  if (prior !== null && priorLine !== undefined && priorLine.item_id === itemId) {
    return postLine(ctx, {
      poId,
      // An explicit warehouse is part of the request (another one is refused
      // as another request). A retry that omits the warehouse is the same
      // request as the first send, so it uses the stored receipt's warehouse.
      warehouseId: parsed.data.warehouseId ?? prior.warehouse_id,
      idempotencyKey,
      qty,
      poLineId: priorLine.purchase_order_line_id,
      unitCost: Number(priorLine.unit_cost),
    });
  }

  if (po.status === 'received' || po.status === 'cancelled') {
    return NextResponse.json(
      { error: 'po_closed', message: `PO is ${po.status}` },
      { status: 409 },
    );
  }

  // WHY this is not `.maybeSingle()`: purchase_order_items has NO unique
  // index on (purchase_order_id, item_id) — only plain indexes (0002:257,
  // 0139) — and one item legitimately appears on two lines of one PO (a
  // re-order line, a backorder release, the same SKU on two pages of a vendor
  // sheet). Both PurchaseOrdersService.create() and PoImportsService.approve()
  // insert one row per document line ON PURPOSE (PO-document fidelity), so
  // duplicates are data, not corruption. supabase-js maybeSingle() turns >1
  // matching row into a PGRST116 *error*, which this route reported as a bare
  // 500 internal_error — so exactly those POs could never be received from a
  // client of this endpoint while the web multi-line dialog handled them
  // fine, and a queued mobile retry would fail forever. Read every matching
  // line and choose one deterministically instead. (SP-064)
  const { data: lineRows, error: lErr } = await ctx.supabase
    .from('purchase_order_items')
    .select('id, item_id, quantity_ordered, quantity_received, unit_cost')
    .eq('organization_id', ctx.organizationId)
    .eq('purchase_order_id', poId)
    .eq('item_id', itemId)
    // NOT created_at — purchase_order_items has no such column (0002:100-110);
    // ordering by it would 42703 the whole lookup. `id` is stable and present.
    .order('id', { ascending: true });
  if (lErr) {
    void reportError(new Error(lErr.message), {
      tag: 'po.receive-line.lookup_line',
      organizationId: ctx.organizationId,
    });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
  const lines = (lineRows ?? []) as {
    id: string;
    item_id: string;
    quantity_ordered: number | string | null;
    quantity_received: number | string | null;
    unit_cost: number | string | null;
  }[];
  if (lines.length === 0) {
    return NextResponse.json(
      { error: 'not_on_po', code: 'not_on_po' },
      { status: 404 },
    );
  }

  const remainingOf = (l: (typeof lines)[number]) =>
    Number(l.quantity_ordered ?? 0) - Number(l.quantity_received ?? 0);
  // Prefer a line that still has quantity outstanding; if every line for this
  // item is already complete, fall back to the first one so an OVER-receipt
  // still lands somewhere real (see the over-receipt note below).
  const line = lines.find((l) => remainingOf(l) > 0) ?? lines[0]!;

  // WHY there is no `remaining <= 0` / `qty > remaining` refusal here:
  // migration 0285_allow_over_receipt removed the DB's `over_receive_blocked`
  // guard — vendors sometimes ship MORE than was ordered and receiving the
  // extras is legitimate (owner decision 2026-07-21); the receipt Notes field
  // records why. ReceivingService.postReceipt and the web receive flow have no
  // such check either. This route used to answer 409 line_already_complete /
  // qty_exceeds_remaining, which (a) contradicted 0285 and (b) is fatal to the
  // mobile outbox: drain-failure.ts treats only a 401 as terminal, so a 409
  // would be re-sent on every drain tick, forever, and the units would never
  // be received from the phone. `remainingAfter` below is intentionally
  // UNCLAMPED — negative means "N over", the same variance the web shows.
  // (SP-124)

  // Pick a warehouse: explicit override → caller's request, else the
  // PO's destination location's warehouse mapping. Mobile sends the
  // selected warehouse from the receive screen.
  const warehouseId =
    parsed.data.warehouseId ??
    (await resolveWarehouseFromLocation(ctx, po.destination_location_id ?? null));
  if (!warehouseId) {
    return NextResponse.json(
      {
        error: 'warehouse_unresolvable',
        message:
          'No warehouseId provided and the PO has no destination location to derive one from.',
      },
      { status: 400 },
    );
  }

  return postLine(ctx, {
    poId,
    warehouseId,
    idempotencyKey,
    qty,
    poLineId: line.id,
    unitCost: Number(line.unit_cost),
  });
}

/** The single-line receipt, and the answer for it. */
async function postLine(
  ctx: ServiceContext,
  p: {
    poId: string;
    warehouseId: string;
    idempotencyKey: string;
    qty: number;
    poLineId: string;
    unitCost: number;
  },
): Promise<NextResponse> {
  try {
    const svc = new ReceivingService(ctx);
    const receipt = await svc.postReceipt({
      purchaseOrderId: p.poId,
      warehouseId: p.warehouseId,
      idempotencyKey: p.idempotencyKey,
      lines: [
        {
          poLineId: p.poLineId,
          qtyReceived: p.qty,
          qtyAccepted: p.qty,
          qtyRejected: 0,
          unitCost: p.unitCost,
        },
      ],
      notes: 'Mobile scan-to-receive',
    });
    revalidateInventoryList(ctx.organizationId);
    return NextResponse.json({
      receiptId: receipt.id,
      receiptNumber: receipt.receipt_number,
      poLineId: p.poLineId,
      qtyReceived: p.qty,
      remainingAfter: await remainingOnLine(ctx, p.poLineId),
    });
  } catch (e) {
    if (e instanceof ServiceError) {
      // Every code the service can raise is mapped: a lot/serial validation
      // refusal from post_receipt_v2, or receiving switched off for the org,
      // answered as a 500 would read to the caller as "the server is broken,
      // retry", and the mobile outbox would send it again forever. A plan
      // limit is 409, as serviceErrorStatus answers it (B158 v): the phone's
      // outbox parks a 409 with its reason, where a 403 with no reason is
      // kept and sent again until the phone has checked it is not the
      // authenticator answer (drain-failure.ts).
      const status =
        e.code === 'conflict' || e.code === 'plan_limit_exceeded'
          ? 409
          : e.code === 'forbidden' || e.code === 'module_disabled'
            ? 403
            : e.code === 'not_found'
              ? 404
              : e.code === 'validation_error'
                ? 400
                : e.code === 'unauthenticated'
                  ? 401
                  : 500;
      return NextResponse.json(
        {
          error: e.code,
          message: e.message,
          // Only a string `details.reason`, and never for an internal_error
          // (server/lib/refusal-reason.ts).
          ...refusalReasonDetails(e),
        },
        { status },
      );
    }
    // A module state that could not be read (docket S81): the fixed
    // try-again answer at warning level, which the phone's outbox sends again.
    if (e instanceof ModulesUnavailableError) {
      return internalErrorResponse(e, 'po.receive-line.module_state', {
        organizationId: ctx.organizationId,
      });
    }
    void reportError(e, {
      tag: 'po.receive-line.unhandled',
      organizationId: ctx.organizationId,
    });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}

interface KeyedReceipt {
  id: string;
  warehouse_id: string;
  lines: { purchase_order_line_id: string; item_id: string; unit_cost: number | string | null }[];
}

/**
 * The receipt of this purchase order that carries this key, with its lines;
 * null when there is none, 'read_failed' when either read failed (reported).
 */
async function receiptForKey(
  ctx: ServiceContext,
  poId: string,
  idempotencyKey: string,
): Promise<KeyedReceipt | null | 'read_failed'> {
  const { data: receipts, error: rErr } = await ctx.supabase
    .from('receipts')
    .select('id, warehouse_id')
    .eq('organization_id', ctx.organizationId)
    .eq('purchase_order_id', poId)
    .eq('idempotency_key', idempotencyKey)
    .order('id', { ascending: true })
    .limit(2);
  if (rErr) {
    void reportError(new Error(rErr.message), {
      tag: 'po.receive-line.lookup_key',
      organizationId: ctx.organizationId,
    });
    return 'read_failed';
  }
  const rows = (receipts ?? []) as { id: string; warehouse_id: string }[];
  if (rows.length === 0) return null;
  // More than one receipt under one key is no single request's answer: no
  // lines, so the caller sends it as another request.
  if (rows.length > 1) return { id: rows[0]!.id, warehouse_id: rows[0]!.warehouse_id, lines: [] };
  const receipt = rows[0]!;
  const { data: lineRows, error: lErr } = await ctx.supabase
    .from('receipt_lines')
    .select('purchase_order_line_id, item_id, unit_cost')
    .eq('receipt_id', receipt.id)
    .order('id', { ascending: true })
    .limit(2);
  if (lErr) {
    void reportError(new Error(lErr.message), {
      tag: 'po.receive-line.lookup_key_lines',
      organizationId: ctx.organizationId,
    });
    return 'read_failed';
  }
  return { ...receipt, lines: (lineRows ?? []) as KeyedReceipt['lines'] };
}

/** Ordered minus received on the line, read after the receipt; null when the
 *  read fails (reported; the receipt stands). Unclamped: negative is "N over". */
async function remainingOnLine(ctx: ServiceContext, poLineId: string): Promise<number | null> {
  const { data, error } = await ctx.supabase
    .from('purchase_order_items')
    .select('quantity_ordered, quantity_received')
    .eq('organization_id', ctx.organizationId)
    .eq('id', poLineId)
    .maybeSingle();
  if (error || !data) {
    void reportError(new Error(error?.message ?? 'line not readable after the receipt'), {
      tag: 'po.receive-line.remaining_after',
      organizationId: ctx.organizationId,
    });
    return null;
  }
  const row = data as { quantity_ordered: number | string | null; quantity_received: number | string | null };
  return Number(row.quantity_ordered ?? 0) - Number(row.quantity_received ?? 0);
}

/**
 * The answer to a refusal of the module or permission check: the same status
 * and body the receipt's own refusal of that check gives (403 with the
 * refusal's code, message and reason), and the fixed try-again answer for a
 * module state that could not be read.
 */
function refusedBeforeTheOrder(e: unknown, organizationId: string): NextResponse {
  if (e instanceof ServiceError) {
    return NextResponse.json(
      { error: e.code, message: e.message, ...refusalReasonDetails(e) },
      { status: 403 },
    );
  }
  if (e instanceof ModulesUnavailableError) {
    return internalErrorResponse(e, 'po.receive-line.module_state', { organizationId });
  }
  throw e;
}

async function resolveWarehouseFromLocation(
  ctx: { supabase: import('@supabase/supabase-js').SupabaseClient },
  locationId: string | null,
): Promise<string | null> {
  if (!locationId) return null;
  const { data } = await ctx.supabase
    .from('locations')
    .select('warehouse_id')
    .eq('id', locationId)
    .maybeSingle();
  return (data?.warehouse_id as string | null) ?? null;
}
