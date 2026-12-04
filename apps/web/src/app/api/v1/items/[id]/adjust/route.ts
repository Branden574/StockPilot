import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import {
  MANUAL_STOCK_QUANTITY_MIN,
  MANUAL_STOCK_REASON_CODE_MAX,
  MANUAL_STOCK_REASON_REQUIRED_COPY,
  MANUAL_STOCK_QUANTITY_TOO_SMALL_COPY,
  OPEN_PURCHASE_ORDER_WARNING_MAX,
} from '@stockpilot/core';

import { ForbiddenError } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { apiContextGate } from '@/server/lib/api-context-gate';
import { revalidateInventoryList } from '@/server/loaders/inventory-list';
import { assertPermission, ServiceError, serviceErrorStatus } from '@/server/services/context';
import { ADJUST_WAREHOUSE_WRITE_REFUSED, InventoryService } from '@/server/services/inventory';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/**
 * A HARD END to the window in which this write can still commit.
 *
 * The project runs Fluid compute with a 300 s default function timeout
 * (Vercel project settings, read 2026-09-22), and no vercel.json glob covers
 * this path, so without this line a stalled request could run, and commit, for
 * up to five minutes after the phone gave up on it at api()'s 20 s timeout.
 * The phone treats such an outcome as UNCONFIRMED and keeps the on-hand
 * labelled until either a read shows the change or the write can no longer
 * land (UNCONFIRMED_SETTLE_MS in apps/mobile/src/lib/unconfirmed-stock.ts).
 * That second bound is only honest if this one exists: 30 s here, plus the
 * database's own 8 s statement_timeout for the authenticated role (pg_roles,
 * read 2026-09-22), plus queueing ahead of it. 30 s is past the phone's own
 * 20 s wait (DEFAULT_TIMEOUT_MS in apps/mobile/src/lib/api.ts), so the server
 * never cuts off a request the phone is still waiting for.
 */
export const maxDuration = 30;

/**
 * Mobile QUICK ADJUST — the REST parity for the web stock adjustment
 * (InventoryService.adjustStock, reached from the item page / adjust dialog).
 *
 * Why this route exists at all: the phone called the `adjust_stock` RPC
 * DIRECTLY with a null location. That is the exact hole the sibling
 * remove-stock route's header warns about — "Mobile MUST go through the
 * service, or a member without stock:adjust could remove stock by calling the
 * RPC directly" — and it was live on the quick-adjust buttons.
 *
 * WHO LANDS HERE, AND SINCE WHEN (corrected 2026-09-25):
 *   • the scan tab's quick adjust, since 2026-09-05, when this route was added
 *     for it;
 *   • the item screen's -5/-1/+1/+5 buttons and "Adjust with reason" sheet,
 *     since the mobile update that carries the 2026-09-25 port. Moving them
 *     here was first written on 2026-09-22, but that work was never merged,
 *     and until 2026-09-25 this header said they had moved when main still
 *     called the RPC. A tap made with no connection is queued on the phone
 *     and replayed here from its outbox with the same body, AT MOST ONCE
 *     (apps/mobile/src/lib/adjust-outbox.ts): this route takes no idempotency
 *     key, so the phone never re-sends an attempt whose answer was lost. The
 *     one 5xx it does send again is the 503 the API context gate marks as
 *     refused before any write (docket S26): the caller's access could not be
 *     checked, so the request was refused before anything below ran.
 *   • NOT phones still running an older bundle: they keep calling the RPC
 *     until they take that update, and the RPC still admits any staff+ member
 *     (0327). Nothing in the database closes that path.
 *
 * Four things went wrong on the direct path, all fixed by routing here:
 *
 *   1. PERMISSION. The RPC checks only `has_org_role(org, 'staff')` (0327) and
 *      the stock_movements write policy is ADDITIVE (`has_org_role(...,'staff')
 *      OR has_permission(...,'stock:adjust')`, 0321), so a 0207 override with
 *      granted=false never binds at RLS. Web refuses via assertPermission;
 *      mobile did not, so a revoked staffer kept adjusting from the phone.
 *   2. STAGING. adjust_stock routes a NULL-location POSITIVE delta into the
 *      Staging bucket (0341 "INCREMENT: land in Staging"), so a manual +1 from
 *      the phone appeared in the put-away worklist as if it were an unprocessed
 *      receipt. adjustStock resolves the item's rack/Unplaced instead.
 *   3. DRAW MODE. Omitting p_mode leaves the default 'placed' path, which
 *      raises `insufficient_placed_stock` for an item whose only unit sits in
 *      Staging — the L4L 2026-08-17 incident. adjustStock passes mode 'any' for
 *      manual null-location removals. The phone gets no mode of its own: its
 *      -1/-5 is a manual removal, drawn exactly as the web adjust dialog's
 *      (the shelf first, in the 'placed' order, then Staging only for what the
 *      shelf does not cover). So a -1 on an item whose remaining units are
 *      only in Staging now succeeds from the phone, where the direct RPC
 *      refused it. A shortfall across ALL holdings (drift) is still refused.
 *      Which warehouse's holdings a null-location draw may reach is unchanged
 *      here (apply_level_delta; the draw-provenance follow-up).
 *   4. The RPC writes no audit row and fires no `stock.low` webhook; the
 *      service does both.
 *
 * Body: { quantityChange, movementType?, reason?, notes?, reasonCode?,
 * reasonText?, acknowledgedPurchaseOrderIds? }. No `locationId`: this is the
 * quick-adjust surface, and letting the service resolve the location is
 * precisely rule 2 above. A location-scoped draw-down is the remove-stock
 * route; a move is the transfer route.
 *
 * ═══ THE BY-HAND GUARDS (2026-12), SWITCHED ON BY THE CLIENT THAT CAN SHOW THEM ═══
 *
 * A phone that shows the reason list sends `reasonCode` (and `reasonText`
 * when the person typed details). For such a request the route runs
 * InventoryService.adjustStockByHand: the reason is required and checked
 * (400 with the sentence, nothing written), and an ADD of an item on an open
 * purchase order the member may open is refused with a 409 whose
 * details.reason is `open_purchase_order` and whose details carry the orders,
 * until the same request comes back with `acknowledgedPurchaseOrderIds`
 * naming every order the warning names (the person saw that list and chose
 * "Add by hand anyway"; core everyOpenPurchaseOrderAcknowledged). The stored
 * reason is composed on the server from the code and details; a `reason` sent
 * alongside is ignored (the phone sends the same words there only so a server
 * without this change still stores them).
 *
 * A request WITHOUT `reasonCode` is an installed phone that has not taken the
 * update: it is handled exactly as before (reason optional, "Mobile detail" /
 * "Mobile scan" from the phone, no warning), because it has no way to show
 * either guard; it never meets a refusal it cannot explain. Its audit row is
 * marked `manual_entry.legacy_client`, so a read-only query can tell when
 * such phones are gone and this path can be closed. The phone's version
 * headers are NOT used for this: they are for counting only
 * (lib/app-version-headers.ts).
 */
const bodyFields = z.object({
  // `.finite()` rejects "Infinity"/"NaN" that coerce would otherwise pass; the
  // ±1,000,000 bound mirrors packages/core adjustStockSchema (the numeric(14,4)
  // column bound). A ZERO delta is refused here rather than silently writing a
  // no-op movement row into the item history.
  quantityChange: z.coerce
    .number()
    .finite()
    .min(-1_000_000)
    .max(1_000_000)
    .refine((v) => v !== 0, 'Enter a non-zero quantity.'),
  // Only the three MANUAL kinds. 'receive_po'/'transfer'/'initial' are written
  // by their own flows and must never be mintable from a quick-adjust tap.
  movementType: z.enum(['add', 'remove', 'adjust']).optional(),
  reason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(2000).optional(),
  // The by-hand guards (header). The code is checked by the service against
  // core's list, so an unknown one gets the plain "Choose a reason" sentence;
  // the details' own limit (400) is the service's too.
  reasonCode: z
    .string()
    .trim()
    .max(MANUAL_STOCK_REASON_CODE_MAX, MANUAL_STOCK_REASON_REQUIRED_COPY)
    .optional(),
  reasonText: z.string().max(2000).optional(),
  // The orders the warning showed, sent back by "Add by hand anyway". Only
  // compared with what the member's own read finds; never looked up.
  acknowledgedPurchaseOrderIds: z
    .array(z.string().uuid())
    .max(OPEN_PURCHASE_ORDER_WARNING_MAX)
    .optional(),
});

const bodySchema = bodyFields.superRefine((v, ctx) => {
  // The by-hand path only (a request with a reason code): a change smaller
  // than the column's four decimals would be stored as 0, a movement that
  // moves nothing (core MANUAL_STOCK_QUANTITY_MIN, as the web action). An
  // older phone (no reason code) keeps today's rule.
  if (v.reasonCode !== undefined && Math.abs(v.quantityChange) < MANUAL_STOCK_QUANTITY_MIN) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: MANUAL_STOCK_QUANTITY_TOO_SMALL_COPY,
      path: ['quantityChange'],
    });
  }
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // First, before the rate limit, the body or the write: a context that could
  // not be built because the caller's access could not be checked answers the
  // 503 the phone may send again (server/lib/api-context-gate.ts).
  const gate = await apiContextGate(req);
  if ('response' in gate) return gate.response;
  const ctx = gate.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  // Per-user throttle — defense-in-depth on top of the service's stock:adjust
  // gate. 60/min is far above a human tapping +1 on a scanned item.
  const rl = await checkRateLimit(`stock-adjust:${ctx.userId}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', message: 'Too many requests — slow down.' },
      {
        status: 429,
        headers: {
          'retry-after': String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))),
        },
      },
    );
  }

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json(
      { error: 'validation_error', message: 'Invalid item id.' },
      { status: 400 },
    );
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Invalid request' },
      { status: 400 },
    );
  }
  const body = parsed.data;

  try {
    // Fail-fast on authorization BEFORE the service reads the item — a caller
    // without stock:adjust shouldn't learn whether the item exists.
    // adjustStock asserts it again (defense in depth).
    assertPermission(ctx, 'stock:adjust');

    const svc = new InventoryService(ctx);
    // Default from the SIGN, not zod's 'adjust': a phone tap of −1 is a
    // removal in the item history, and mislabelling it would corrupt the
    // movement-kind filters that Activity and the exports read.
    const movementType = body.movementType ?? (body.quantityChange > 0 ? 'add' : 'remove');
    const item = (
      body.reasonCode !== undefined
        ? await svc.adjustStockByHand({
            itemId: id,
            quantityChange: body.quantityChange,
            movementType,
            reasonCode: body.reasonCode,
            reasonText: body.reasonText,
            notes: body.notes,
            acknowledgedPurchaseOrderIds: body.acknowledgedPurchaseOrderIds,
          })
        : await svc.adjustStock(
            {
              itemId: id,
              quantityChange: body.quantityChange,
              movementType,
              reason: body.reason,
              notes: body.notes,
            },
            { auditExtra: () => ({ manual_entry: { reason_code: null, legacy_client: true } }) },
          )
    ) as { quantity_on_hand?: number } | null;

    // The adjustment changes the on-hand total shown in the cached Items/Books
    // views — refresh the org cache, same as every other stock write.
    //
    // The stock movement has COMMITTED by this line. An invalidation that
    // threw used to fall into the catch below and answer 500, telling the
    // phone its adjustment failed when it had not: the operator taps again
    // and the stock moves twice (and the phone's outbox, which never re-sends
    // an answer it lost, would park a write that landed as "not confirmed").
    // Every manual phone adjustment on a current bundle lands here: the scan
    // tab, and the item screen's +/-1, +/-5 and "Adjust with reason", online
    // or replayed from the outbox (see the header for since when). A missed
    // invalidation costs at most the 60 s list-cache window; a false failure
    // costs a double count. Report it, never fail.
    try {
      revalidateInventoryList(ctx.organizationId);
    } catch (err) {
      void reportError(err, { tag: 'api.v1.items.adjust.revalidate' });
    }

    // adjust_stock is atomic and RETURNS the authoritative row, so the phone can
    // render the true new quantity instead of its own optimistic arithmetic
    // (which drifts the moment two people adjust the same item).
    return NextResponse.json({
      ok: true,
      ...(typeof item?.quantity_on_hand === 'number'
        ? { quantityOnHand: Number(item.quantity_on_hand) }
        : {}),
    });
  } catch (e) {
    // The service already maps the RPC's raise-exception strings
    // (insufficient_placed_stock BEFORE insufficient_stock — they are different
    // classes and the general one does not contain the specific one) plus the
    // archived-item refusal into ServiceErrors with human copy. Pass those
    // through verbatim; only a genuinely unknown failure becomes a 500.
    if (e instanceof ServiceError) {
      return NextResponse.json(
        {
          error: e.code,
          message: e.message,
          // `details` is app-authored for every code except internal_error
          // (whose detail is raw DB text, S13) — the same rule the transfer
          // route applies. It is what carries `reason: 'aal2_required'` from
          // the MFA gate (mfaGateError), which the phone needs to tell "sign in
          // again with your authenticator" apart from "you lack stock:adjust";
          // both are a 403 'forbidden' and only this field differs.
          ...(e.code !== 'internal_error' && e.details ? { details: e.details } : {}),
        },
        { status: serviceErrorStatus(e.code) },
      );
    }
    // The warehouse helpers throw ForbiddenError, not ServiceError. adjustStock
    // converts its own warehouse refusal, but any ForbiddenError that still
    // reaches here is an authorization refusal decided BEFORE the write, and
    // must never become a 500: the phone reads a 5xx as "may or may not have
    // been saved" and the operator taps again. Its raw message names the
    // warehouse uuid, so the phone gets the fixed sentence instead.
    //
    // Nothing in this catch answers the gate's 503 marker, whatever it caught:
    // by now the service may have written, and only a refusal made before the
    // work may say nothing was written (docket S26). Even the gate's own two
    // error classes, thrown in here, stay the 500 below, which the phone reads
    // as not confirmed.
    if (e instanceof ForbiddenError) {
      return NextResponse.json(
        { error: 'forbidden', message: ADJUST_WAREHOUSE_WRITE_REFUSED },
        { status: 403 },
      );
    }
    void reportError(e, { tag: 'api.v1.items.adjust' });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
