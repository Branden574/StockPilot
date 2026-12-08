import 'server-only';

import { createHash } from 'node:crypto';

import { reportError } from '@/lib/error-reporter';
import { receiptPostedPayload } from '@/server/lib/export-event-payloads';
import { publishOutboxEvent } from '@/server/lib/outbox-events';
import { audit, auditMany } from './audit';
import { assertModuleEnabled, assertPermission, ServiceError, withContext, type ServiceContext } from './context';
import { dbGuardRefusal } from './lib/db-guard-refusal';
import { dispatchEvent } from './integration-events';
import {
  fetchAllRowsByIds,
  rawErrorText,
  reportDegradedRead,
  writeInIdBatches,
} from './lib/fetch-by-ids';
import { readInActiveOrg } from './lib/in-active-org';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import { assertCanReverseReceipt, assertRoleCanPostReceipt } from './lib/receipt-post-rule';

import { DELETED_USER_LABEL, isDeletedPerson, REVERSE_MANAGER_ONLY_COPY } from '@stockpilot/core';
import type {
  PostReceiptInput,
  ReverseReceiptInput,
} from '@stockpilot/core';

export interface ReceiptRow {
  id: string;
  organization_id: string;
  purchase_order_id: string;
  warehouse_id: string;
  receipt_number: string;
  status: 'draft' | 'posted' | 'reversed' | 'reversal' | 'canceled';
  reversed_receipt_id: string | null;
  reversal_reason: string | null;
  notes: string | null;
  /** null once the receiver deleted their account (0393; see deleted_users). */
  received_by: string | null;
  received_at: string;
  /** 0393: {received_by: when} once the receiver deleted their account. */
  deleted_users?: unknown;
  /**
   * Display name of the user who posted the receipt, resolved from
   * user_profiles (full_name → email → 'Unknown'; "Deleted user" when the
   * receiver deleted their account, 0393). Only populated by
   * listForPurchaseOrder(); the RPC-returning paths (postReceipt/reverse)
   * leave it undefined since they're not rendered in the history view.
   */
  received_by_name?: string | null;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReceiptLineRow {
  id: string;
  receipt_id: string;
  purchase_order_line_id: string;
  item_id: string;
  qty_received_base: number;
  qty_accepted_base: number;
  qty_rejected_base: number;
  base_uom: string;
  unit_cost: number;
  notes: string | null;
  created_at: string;
}

/**
 * Computes a deterministic SHA-256 of the normalized receipt request, used
 * by the post_receipt_v2 RPC for idempotency-key payload comparison.
 *
 * Normalization: stable sort lines by poLineId, fixed-decimal numeric fields,
 * exclude the idempotency key itself (it's the lookup, not the payload).
 */
export function hashReceiptRequest(input: PostReceiptInput): string {
  const normalized = JSON.stringify({
    purchaseOrderId: input.purchaseOrderId,
    warehouseId: input.warehouseId,
    notes: input.notes ?? null,
    lines: [...input.lines]
      .sort((a, b) => a.poLineId.localeCompare(b.poLineId))
      .map((l) => ({
        poLineId: l.poLineId,
        qtyReceived: Number(l.qtyReceived).toFixed(4),
        qtyAccepted: Number(l.qtyAccepted).toFixed(4),
        qtyRejected: Number(l.qtyRejected ?? 0).toFixed(4),
        unitCost:
          l.unitCost === undefined ? null : Number(l.unitCost).toFixed(4),
        notes: l.notes ?? null,
        lots: (l.lots ?? []).map((lot) => ({
          lotNumber: lot.lotNumber,
          expirationDate: lot.expirationDate ?? null,
          qtyBase: Number(lot.qtyBase).toFixed(4),
        })),
        serials: l.serials ?? [],
      })),
  });
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * True when post_receipt_v2's answer is a receipt this request posted: of its
 * purchase order and warehouse (ids compared in lower case, as the database
 * returns them), in the caller's organization, recorded with
 * its key (receipts.idempotency_key, written with the receipt) by the caller
 * (received_by = auth.uid() at insert). A missing receipt answers a row of
 * nulls, which fails on the id.
 */
function isReceiptOfRequest(
  receipt: ReceiptRow | null,
  input: PostReceiptInput,
  ctx: Pick<ServiceContext, 'organizationId' | 'userId'>,
): receipt is ReceiptRow {
  return (
    receipt !== null &&
    typeof receipt === 'object' &&
    typeof receipt.id === 'string' &&
    receipt.id.length > 0 &&
    receipt.organization_id === ctx.organizationId &&
    typeof receipt.purchase_order_id === 'string' &&
    receipt.purchase_order_id.toLowerCase() === input.purchaseOrderId.toLowerCase() &&
    typeof receipt.warehouse_id === 'string' &&
    receipt.warehouse_id.toLowerCase() === input.warehouseId.toLowerCase() &&
    receipt.idempotency_key === input.idempotencyKey &&
    receipt.received_by === ctx.userId
  );
}

export class ReceivingService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new ReceivingService(await withContext());
  }

  async listForPurchaseOrder(poId: string): Promise<{
    receipts: ReceiptRow[];
    lines: ReceiptLineRow[];
  }> {
    assertModuleEnabled(this.ctx, 'receiving');
    const { data: receipts, error: rErr } = await this.ctx.supabase
      .from('receipts')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('purchase_order_id', poId)
      .order('received_at', { ascending: false });
    if (rErr) throw new ServiceError('internal_error', rErr.message);

    const ids = (receipts ?? []).map((r) => r.id as string);
    if (ids.length === 0) return { receipts: [], lines: [] };

    // Paginate: a long-lived PO can accumulate >1000 receipt_lines across many
    // receipts, and the PDF/detail totals sum these — a silent 1000-row cap
    // would understate accepted/rejected. Stable .order('id') per the helper.
    // Batched by receipt too: a PO's receipts have no cap.
    const ctx = this.ctx;
    const lines = await fetchAllRowsByIds<Record<string, unknown>>(
      ids,
      (batch) => (from, to) =>
        ctx.supabase
          .from('receipt_lines')
          .select('*')
          .in('receipt_id', batch)
          .order('id')
          .range(from, to),
    );

    // Resolve received_by → display name so the history can show WHO received
    // each delivery (full_name, falling back to email). Read-only, org-scoped
    // via RLS on user_profiles — same pattern as order-requests.
    type ProfileRow = { id: string; full_name: string | null; email: string | null };
    const receiverIds = Array.from(
      new Set(
        (receipts ?? [])
          .map((r) => r.received_by as string | null)
          .filter((v): v is string => Boolean(v)),
      ),
    );
    const nameById = new Map<string, string>();
    if (receiverIds.length > 0) {
      // A label: a failed read shows "Unknown" (as before) but is reported
      // now instead of ignored.
      try {
        const profs = await fetchAllRowsByIds<ProfileRow>(
          receiverIds,
          (batch) => (from, to) =>
            ctx.supabase
              .from('user_profiles')
              .select('id, full_name, email')
              .in('id', batch)
              .order('id')
              .range(from, to),
        );
        for (const p of profs) {
          nameById.set(p.id, (p.full_name || p.email || 'Unknown').trim());
        }
      } catch (err) {
        reportDegradedRead('receiving.receiver_names', err, { users: receiverIds.length });
      }
    }

    // A receiver who deleted their account leaves received_by null with the
    // row's deleted_users stamp (0393; select('*') carries it): "Deleted
    // user", never "Unknown". The PDF and the history read this one field.
    const receiptsWithNames = (receipts ?? []).map((r) => ({
      ...(r as Record<string, unknown>),
      received_by_name: isDeletedPerson(r.received_by as string | null, r.deleted_users, 'received_by')
        ? DELETED_USER_LABEL
        : (nameById.get(r.received_by as string) ?? 'Unknown'),
    })) as unknown as ReceiptRow[];

    return {
      receipts: receiptsWithNames,
      lines: lines as unknown as ReceiptLineRow[],
    };
  }

  /**
   * Each PO line's item, in one batched read of the receipt's PO lines. Null
   * when the read fails. Used twice: to put the lines in lock order before the
   * RPC (L27) and, after it, to find the items the receipt may revive.
   */
  private async itemIdsByPoLine(
    poLineIds: readonly string[],
  ): Promise<{ ok: true; map: Map<string, string | null> } | { ok: false; err: unknown }> {
    try {
      const ctx = this.ctx;
      const rows = await fetchAllRowsByIds<{ id: string; item_id: string | null }>(
        poLineIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('purchase_order_items')
            .select('id, item_id')
            .in('id', batch)
            .order('id')
            .range(from, to),
      );
      return { ok: true, map: new Map(rows.map((r) => [r.id, r.item_id])) };
    } catch (err) {
      return { ok: false, err };
    }
  }

  /**
   * Posts a receipt via the post_receipt_v2 RPC. Idempotency-key-protected:
   * same key + same payload returns the original receipt; same key + different
   * payload throws conflict.
   */
  async postReceipt(input: PostReceiptInput): Promise<ReceiptRow> {
    assertModuleEnabled(this.ctx, 'receiving');
    // The rule post_receipt_v2 applies (core canPostReceipt: manager or above
    // with stock:adjust and purchase_orders:read), before anything is read.
    // The receive-line route asks the same checks (assertCanPostReceipt). A
    // purchase order is received only by someone who may read it: the
    // database answers anyone else po_not_found, so the refusal names the
    // permission here.
    assertPermission(this.ctx, 'stock:adjust');
    assertRoleCanPostReceipt(this.ctx);
    assertPermission(this.ctx, 'purchase_orders:read');

    const requestHash = hashReceiptRequest(input);

    // S39: the PO is read in THIS organization first, and a miss refuses
    // before the function. post_receipt_v2 decides on the PO's own
    // organization, so for a member of two organizations a page or phone
    // screen left open after a switch received stock into the other
    // organization while the audit row, the receipt.posted outbox row, the
    // po.received webhook and the cache invalidation below went to this one
    // (and this organization's QuickBooks acknowledged a receipt it could not
    // find, so the other one never made the Bill). It runs beside the PO line
    // read below, which never rejects; a miss rejects the pair.
    //
    // Lines in item order, then PO line order (L27). post_receipt_v2 takes
    // each line's item lock in the order the lines arrive, so two receipts
    // naming the same items in opposite orders could wait on each other; one
    // order for every receipt removes that. Web and phone both post through
    // here. The hash above sorts its own copy, so it is unchanged. When the
    // item read fails the receipt still posts, in PO line order (the RPC
    // checks every line itself).
    const [, itemsRead] = await Promise.all([
      readInActiveOrg(this.ctx, 'purchase_orders', input.purchaseOrderId, 'PO or line not found.'),
      this.itemIdsByPoLine(input.lines.map((l) => l.poLineId)),
    ]);
    if (!itemsRead.ok) {
      reportDegradedRead('receiving.line_lock_order', itemsRead.err, {
        lines: input.lines.length,
      });
    }
    const itemOf = itemsRead.ok ? itemsRead.map : new Map<string, string | null>();
    const lines = [...input.lines].sort((a, b) => {
      const ia = itemOf.get(a.poLineId) ?? '';
      const ib = itemOf.get(b.poLineId) ?? '';
      if (ia !== ib) return ia < ib ? -1 : 1;
      return a.poLineId < b.poLineId ? -1 : a.poLineId > b.poLineId ? 1 : 0;
    });

    const { data, error } = await this.ctx.supabase.rpc('post_receipt_v2', {
      p_purchase_order_id: input.purchaseOrderId,
      p_warehouse_id: input.warehouseId,
      p_lines: lines.map((l) => ({
        po_line_id: l.poLineId,
        qty_received: l.qtyReceived,
        qty_accepted: l.qtyAccepted,
        qty_rejected: l.qtyRejected ?? 0,
        unit_cost: l.unitCost ?? 0,
        notes: l.notes ?? null,
        lots: l.lots?.map((lot) => ({
          lot_number: lot.lotNumber,
          expiration_date: lot.expirationDate ?? null,
          qty_base: lot.qtyBase,
        })),
        serials: l.serials,
      })),
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_notes: input.notes ?? null,
    });
    if (error) {
      // 0395: post_receipt_v2 refuses a caller without stock:adjust itself
      // (42501 forbidden, hint permission), as assertPermission above does.
      const guard = dbGuardRefusal(error, 'receipt_post');
      if (guard) throw guard;
      // A line accepting a kit's pre-assembled stock (0366): kits are built
      // from their components, so receiving one would add kits with no
      // component drawn. Matched on the hint, which is exact; the message is
      // written for people and names the kit when the caller can see it, so
      // it must not reach the substring arms below.
      if ((error as { hint?: string | null }).hint === 'po_line_bundle') {
        throw new ServiceError(
          'validation_error',
          error.message ||
            "A pre-assembled kit can't be received: kits are built from their components. Leave that line at 0 and receive the rest.",
        );
      }
      // Same key, different request (raised as 55000 since 0367; it was
      // 40001, which PostgREST < 16 retried forever). Matched on the message,
      // never the code.
      if (error.message.includes('idempotency_conflict')) {
        throw await this.receiptKeyConflict(input);
      }
      if (error.message.includes('po_already_closed')) {
        throw new ServiceError(
          'conflict',
          'This PO is already closed and cannot accept further receipts.',
        );
      }
      if (error.message.includes('forbidden')) {
        throw new ServiceError('forbidden', 'You cannot post receipts for this PO.');
      }
      if (error.message.includes('po_not_found') || error.message.includes('po_line_not_found')) {
        throw new ServiceError('not_found', 'PO or line not found.');
      }
      // Map the RPC's remaining raise_exception codes to clear, actionable
      // messages. Without these they fell through to the masked generic
      // "An internal error occurred", which is exactly what hid the
      // over-receipt block from warehouse staff (2026-07-21). Over-receipt
      // itself is now ALLOWED (migration 0285) so `over_receive_blocked` no
      // longer fires, but the rest still guard real data-integrity mistakes.
      if (error.message.includes('over_receive_blocked')) {
        // Defensive only — the DB guard was removed in 0285. If an older
        // function version is somehow live, surface a clear message.
        throw new ServiceError(
          'validation_error',
          'That receipt exceeds the ordered quantity. Over-receipts are allowed — reload the page and try again; if it persists, the server may still be updating.',
        );
      }
      if (error.message.includes('negative_quantity')) {
        throw new ServiceError(
          'validation_error',
          'Received, accepted, and rejected quantities must each be zero or more.',
        );
      }
      if (error.message.includes('lot_required')) {
        throw new ServiceError(
          'validation_error',
          'This item is lot-tracked — enter at least one lot covering the accepted quantity.',
        );
      }
      if (error.message.includes('lot_qty_mismatch')) {
        throw new ServiceError(
          'validation_error',
          'The lot quantities must add up to the accepted quantity for this line.',
        );
      }
      // Raised only by the 'serial_optional' branch (migration 0296): serials
      // are welcome but must never outnumber the units that actually arrived,
      // or the tagged and untagged halves double-count. Checked BEFORE the
      // exact-count arm below purely for readability — the three strings are
      // mutually exclusive, so order is not load-bearing.
      if (error.message.includes('serial_count_exceeds_quantity')) {
        throw new ServiceError(
          'validation_error',
          'More serial numbers were entered than units accepted. Remove the extras, or raise the accepted quantity.',
        );
      }
      if (
        error.message.includes('serials_required') ||
        error.message.includes('serial_count_mismatch')
      ) {
        throw new ServiceError(
          'validation_error',
          'This item is serial-tracked — enter exactly one serial number per accepted unit.',
        );
      }
      // serial_registry carries UNIQUE (organization_id, item_id,
      // serial_number). Posting a serial the item already holds raises 23505
      // straight out of the INSERT, with no named RPC code to match on, so it
      // used to fall through to the masked generic "An internal error
      // occurred." 'serial_optional' makes this far easier to hit (staff
      // scanning the same tag twice on a partially tagged receipt), and pgTAP
      // 0296 assertions 19-20 prove both serial modes land on this same code.
      if (error.code === '23505' && `${error.message} ${error.details ?? ''}`.includes('serial_registry')) {
        throw new ServiceError(
          'conflict',
          'That serial number is already registered for this item.',
        );
      }
      throw new ServiceError('internal_error', error.message);
    }

    // A key the function has seen is answered with the receipt its stored
    // row names (0013). That answer is used only when it is what a retry of
    // THIS request gets back: a receipt of this purchase order, into this
    // warehouse, in this organization, recorded with this key by this
    // person. A first post always returns its own new receipt, which matches.
    // Anything else is the same conflict as a key sent with other lines (the
    // receipts route tags it idempotency_conflict); the function wrote
    // nothing for it, so no receipt audit row, outbox event, webhook or cache
    // step runs (the refusal itself is audited).
    const receipt = data as unknown as ReceiptRow | null;
    if (!isReceiptOfRequest(receipt, input, this.ctx)) {
      throw await this.receiptKeyConflict(input);
    }

    // post_receipt_v2 put the accepted units into stock (adjust_stock), or,
    // for a key it has seen, nothing; a list read again then costs nothing.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'receipt.post');

    const totalAccepted = input.lines.reduce((s, l) => s + l.qtyAccepted, 0);
    const totalRejected = input.lines.reduce((s, l) => s + (l.qtyRejected ?? 0), 0);

    // Once per receipt. post_receipt_v2 answers a first post and a retry of
    // it with the same receipt row, so the answer cannot say which this is.
    // The export event can: its key (receipt.posted:<receipt id>) is unique
    // per organization, and publish_outbox returns the new event's id only
    // to the one call that records it and null to every other one, two calls
    // at once included (the unique index lets one insert). So the event is recorded
    // first, and the audit row, the webhook / Slack / Teams messages and the
    // auto-unarchive follow only for the call that recorded it. A retry,
    // even one that arrives while the first post is still running, writes
    // nothing again. When the event's write fails or its answer is not
    // known, the rest still runs (a second audit row is better than none).
    // The one gap: if this process stops after the event is recorded and
    // before the audit row below (one await), every retry answers false and
    // that receipt keeps no audit row or po.received message; its stock and
    // its QuickBooks Bill are unaffected (the restock trigger unarchives).
    //
    // The QuickBooks Bill is made from this event. Recorded through the
    // service client by the one export-event helper
    // (server/lib/outbox-events.ts), after the receipt posted; it never
    // throws, so a failed write does not undo the receipt, and it reports one.
    const firstAnswer = await publishOutboxEvent(this.ctx, {
      topic: 'receipt.posted',
      aggregateId: receipt.id,
      payload: receiptPostedPayload({
        purchaseOrderId: input.purchaseOrderId,
        warehouseId: receipt.warehouse_id,
        receiptNumber: receipt.receipt_number,
        lineCount: input.lines.length,
        totalAccepted,
        totalRejected,
      }),
    });
    if (firstAnswer === false) return receipt;

    await audit(
      {
        event: 'stock.receipt.posted',
        entityType: 'receipt',
        entityId: receipt.id,
        warehouseId: receipt.warehouse_id,
        after: {
          purchaseOrderId: input.purchaseOrderId,
          receiptNumber: receipt.receipt_number,
          lineCount: input.lines.length,
          totalAccepted,
          totalRejected,
        },
      },
      this.ctx,
    );

    // Fan out to configured webhooks / Slack / Teams (best-effort, no-op when
    // the org has no endpoints).
    void dispatchEvent(this.ctx.organizationId, 'po.received', {
      id: input.purchaseOrderId,
      receiptNumber: receipt.receipt_number,
      totalAccepted,
    });

    // Auto-unarchive any items that were archived before this receipt. A
    // receipt against an archived item is an implicit "bring it back" —
    // otherwise the stock arrives silently into a SKU that's invisible on
    // the Items list. Only lines that ACCEPTED stock count: a fully-rejected
    // line adds no sellable stock, so it shouldn't revive the SKU.
    //
    // Awaited (not fire-and-forget): the unarchive does several DB
    // round-trips + audit inserts, and on serverless the function context
    // freezes once the response flushes — a bare `void` promise could be
    // dropped mid-flight, leaving the item archived or the audit rows
    // unwritten. It's wrapped in try/catch + reportError, so awaiting can't
    // fail the receipt. 'discontinued' items are left alone (stronger signal).
    await this.maybeAutoUnarchive(
      input.lines.filter((l) => Number(l.qtyAccepted) > 0).map((l) => l.poLineId),
      receipt.id,
      itemsRead,
    );

    return receipt;
  }

  /** The one refusal for a key that does not belong to this request: audited,
   *  and worded as the receipts route and the phone already read it. */
  private async receiptKeyConflict(input: PostReceiptInput): Promise<ServiceError> {
    await audit(
      {
        event: 'idempotency.conflict',
        entityType: 'receipt',
        extra: { purchaseOrderId: input.purchaseOrderId },
      },
      this.ctx,
    );
    return new ServiceError(
      'conflict',
      'A different receipt was already submitted with this idempotency key. Refresh and try again.',
    );
  }

  /**
   * If any items targeted by this receipt's lines are currently
   * `status='archived'`, flip them back to `'active'` and audit each
   * change. Idempotent — only affects rows whose status is still
   * 'archived' at update time.
   */
  private async maybeAutoUnarchive(
    poLineIds: string[],
    receiptId: string,
    itemsRead: Awaited<ReturnType<ReceivingService['itemIdsByPoLine']>>,
  ): Promise<void> {
    try {
      if (poLineIds.length === 0) return;

      // Every read here is batched (a receipt's lines have no cap; one
      // `.in()` past ~215 ids fails) and its error is BOUND: they used to be
      // ignored, so a failed read quietly skipped the unarchive. Skipping is
      // still the safe outcome (the DB restock trigger is the backstop), but
      // it is reported now.
      const ctx = this.ctx;
      const skip = (step: string, err: unknown) => {
        void reportError(new Error(rawErrorText(err)), {
          tag: `receiving.auto_unarchive.${step}`,
          organizationId: this.ctx.organizationId,
        });
      };

      // poLineId → item_id, from the one read postReceipt made before the RPC.
      if (!itemsRead.ok) return skip('lines', itemsRead.err);
      const itemIds = Array.from(
        new Set(
          poLineIds.map((id) => itemsRead.map.get(id)).filter((x): x is string => !!x),
        ),
      );
      if (itemIds.length === 0) return;

      // Which of those items are currently archived? Scoped to
      // auto_archived=true (migration 0266) — a receipt implicitly
      // revives an item the ZERO-STOCK CRON archived, but must never
      // silently un-retire a SKU a human deliberately archived (a
      // discontinued line that still happens to receive a return/
      // correction). Mirrors the DB's own restock trigger
      // (_auto_restock_restore), which carries the identical guard.
      let archived: Array<{ id: string; name: string }>;
      try {
        archived = await fetchAllRowsByIds<{ id: string; name: string }>(
          itemIds,
          (batch) => (from, to) =>
            ctx.supabase
              .from('inventory_items')
              .select('id, name')
              .eq('organization_id', ctx.organizationId)
              .in('id', batch)
              .eq('status', 'archived')
              .eq('auto_archived', true)
              .order('id')
              .range(from, to),
        );
      } catch (err) {
        return skip('candidates', err);
      }
      if (archived.length === 0) return;

      // Flip them back to active AND clear auto_archived — mirrors the DB
      // restock trigger (_auto_restock_restore) exactly, so a later
      // zero-stock crossing is eligible for the cron again (which only
      // selects auto_archived=false candidates; a stale `true` here would
      // permanently hide this item from future auto-archiving). The
      // `eq('status', 'archived')` guard makes this race-safe: if another
      // writer un-archived between the SELECT and the UPDATE we don't
      // accidentally touch 'discontinued' or anything else. One batch at a
      // time; whatever committed is invalidated and audited even when a
      // later batch fails.
      const flip = await writeInIdBatches<string, { id: string; name: string }>(
        archived.map((a) => a.id),
        (batch) =>
          ctx.supabase
            .from('inventory_items')
            .update({ status: 'active', auto_archived: false })
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .eq('status', 'archived')
            .select('id, name'),
      );
      if (flip.error !== null) {
        void reportError(new Error(flip.error), {
          tag: 'receiving.auto_unarchive.update',
          organizationId: this.ctx.organizationId,
          extra: { restored: flip.rows.length, notRestored: flip.notWritten.length },
        });
      }
      if (flip.rows.length === 0) return;
      // An archived row coming back to 'active' re-enters the default view.
      invalidateInventoryListAfterWrite(this.ctx.organizationId, 'receipt.auto_unarchive');

      // One audit row per item THIS call actually flipped — iterate the
      // UPDATE's returned rows, not the earlier SELECT. The
      // eq('status','archived') guard means a concurrent receipt flips a
      // given row only once; auditing the SELECT result would emit a
      // duplicate 'restored' entry for the loser of the race.
      // Batched INSERTs (auditMany), not one awaited request per item.
      await auditMany(
        flip.rows.map((item) => ({
          event: 'inventory.item.restored' as const,
          entityType: 'inventory_item',
          entityId: item.id,
          after: { status: 'active' },
          before: { status: 'archived' },
          extra: { reason: 'receipt_posted', receiptId, itemName: item.name },
        })),
        this.ctx,
      );
    } catch (e) {
      void reportError(e, {
        tag: 'receiving.auto_unarchive.unhandled',
        organizationId: this.ctx.organizationId,
      });
    }
  }

  /**
   * Reverses a previously posted receipt: writes a sibling reversal receipt
   * with negative line quantities and stock movements. The original is marked
   * 'reversed' but its row is preserved for audit history.
   */
  async reverseReceipt(input: ReverseReceiptInput): Promise<ReceiptRow> {
    // The module, then the rule reverse_receipt applies, the same as a post's
    // (core canPostReceipt: manager or above with stock:adjust), before
    // anything is read, so a real and a made-up receipt id get the same
    // answer. One helper, so the parity test checks what runs here.
    // The helper asks View purchase orders last: the database refuses the
    // whole reversal (po_not_found) for anyone who may not read the purchase
    // order, so the refusal names the permission first.
    assertCanReverseReceipt(this.ctx);

    // S39: the receipt is read in THIS organization first, and a miss refuses
    // before the function, which decides on the receipt's own organization:
    // the audit row below (with the reason) is written here.
    await readInActiveOrg(this.ctx, 'receipts', input.receiptId, 'Receipt not found.');
    const { data, error } = await this.ctx.supabase.rpc('reverse_receipt', {
      p_receipt_id: input.receiptId,
      p_reason: input.reason,
    });
    if (error) {
      // 0395: reverse_receipt refuses a caller without stock:adjust itself
      // (42501 forbidden, hint permission); before the 'forbidden' arm.
      const guard = dbGuardRefusal(error, 'receipt_reverse');
      if (guard) throw guard;
      if (error.message.includes('receipt_already_reversed')) {
        throw new ServiceError('conflict', 'This receipt has already been reversed.');
      }
      if (error.code === '42501' && error.message === 'forbidden') {
        // The body's own has_org_role(org, 'manager') check, matched exactly.
        throw new ServiceError('forbidden', REVERSE_MANAGER_ONLY_COPY);
      }
      if (error.message.includes('receipt_not_found')) {
        throw new ServiceError('not_found', 'Receipt not found.');
      }
      // The reversal locks the purchase order as the caller first, so a
      // purchase order (or line) the caller cannot read refuses the whole
      // reversal (P0002), and nothing is changed. Same words as a post.
      if (error.message.includes('po_not_found') || error.message.includes('po_line_not_found')) {
        throw new ServiceError('not_found', 'PO or line not found.');
      }
      // adjust_stock raises this when the reversal would push on-hand below 0 —
      // i.e. some of the received stock was already shipped/used. The most
      // likely real-world reversal failure; surface it clearly, not as a 500.
      if (error.message.includes('insufficient_stock')) {
        throw new ServiceError(
          'conflict',
          'Cannot reverse: some of this received stock has already been shipped, used, or moved, so on-hand would go negative. Adjust stock back up (or use a return) first, then reverse.',
        );
      }
      if (error.message.includes('item_not_found')) {
        throw new ServiceError('not_found', 'An item on this receipt no longer exists.');
      }
      throw new ServiceError('internal_error', error.message);
    }
    // reverse_receipt takes the received units back out (adjust_stock).
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'receipt.reverse');

    const reversal = data as unknown as ReceiptRow;
    await audit(
      {
        event: 'stock.receipt.reversed',
        entityType: 'receipt',
        entityId: input.receiptId,
        warehouseId: reversal.warehouse_id,
        after: {
          reversalReceiptId: reversal.id,
          reason: input.reason,
        },
      },
      this.ctx,
    );

    return reversal;
  }
}
