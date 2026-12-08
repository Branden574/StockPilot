import 'server-only';

import { reportError } from '@/lib/error-reporter';
import {
  purchaseOrderOrderedPayload,
  receiptPostedPayload,
  RETURN_CLOSED_LINE_COLUMNS,
  returnClosedPayload,
  returnCreatedPayload,
  type ReturnClosedLine,
} from '@/server/lib/export-event-payloads';
import { queueMissedExportEvent, type MissedExportEvent } from '@/server/lib/outbox-events';

import { listRows } from './lib/list-rows';
import { fetchAllRows } from './lib/paginate';

/**
 * Records the export events a member's action could not record when it
 * happened (docket B85, migration 0528).
 *
 * The export-event helper notes a missed event in the database (which event,
 * never its payload). This run, a stage of the export drain's cron, reads the
 * pending notes, rebuilds each payload from the stored record with the
 * builders the actions use (server/lib/export-event-payloads.ts), and hands
 * it to the database through the helper's queueMissedExportEvent. The
 * database decides everything that matters, under a lock on the note: it
 * records the event once, never one missed 24 hours ago or more (marked
 * expired and reported), never one whose record is gone, cancelled or
 * reversed, never one already recorded. Two runs at once settle a note once.
 *
 * Never throws: a failure here must not stop the drain that follows. A
 * database without the table (this web deployed before the migration) is
 * today's behaviour: nothing read, nothing reported.
 */

/** How many pending notes one run reads, oldest first. */
export const MISSED_EXPORT_BATCH = 50;

/**
 * How long after the cron starts this stage may still start a note (the cron
 * counts it from its own start and never past the run's deadline). Each note
 * is a read or two and one write; the rest wait for the next tick.
 */
export const MISSED_EXPORT_SHARE_MS = 5_000;

const TAG = 'outbox.publish';

export interface MissedExportRunResult {
  /** Pending notes read. */
  read: number;
  /** Events recorded by this run. */
  queued: number;
  /** Notes marked expired (missed 24 hours ago or more); each is reported. */
  expired: number;
  /** Notes settled without recording: already recorded, or a record no longer exportable. */
  dropped: number;
  /** Notes left pending for the next tick (no payload could be built and the note is not 24 hours old, the answer is not known, or time ran out). */
  left: number;
}

type AdminClient = { from: (table: string) => any };

interface NoteRow {
  id: string;
  organization_id: string;
  topic: string;
  aggregate_id: string;
}

/** PostgREST and Postgres answers for "no such table". */
function tableAbsent(error: { code?: string } | null): boolean {
  return error?.code === 'PGRST205' || error?.code === '42P01';
}

/** The one row of a read by id (a list of at most two), or null; throws on an error answer. */
async function oneRow<Row>(table: string, query: PromiseLike<any>): Promise<Row | null> {
  const res = await query;
  if (res.error) throw new Error(`${table} select failed`, { cause: res.error });
  const rows = listRows<Row>(table, res);
  return rows.length === 1 ? rows[0]! : null;
}

/**
 * The payload of one noted event, from the stored record, in its
 * organization. null when the record is not there (the database then settles
 * the note without recording). Throws when a read fails: the run then hands
 * the note over with no payload, so the database can still expire it.
 */
export async function missedExportPayload(
  admin: AdminClient,
  missed: MissedExportEvent,
): Promise<Record<string, unknown> | null> {
  const { organizationId, aggregateId } = missed;
  switch (missed.topic) {
    case 'purchase_order.ordered':
      return purchaseOrderOrderedPayload(aggregateId);
    case 'receipt.posted': {
      const receipt = await oneRow<{
        purchase_order_id: string;
        warehouse_id: string;
        receipt_number: string;
      }>(
        'receipts',
        admin
          .from('receipts')
          .select('purchase_order_id, warehouse_id, receipt_number')
          .eq('organization_id', organizationId)
          .eq('id', aggregateId)
          .limit(2),
      );
      if (!receipt) return null;
      const lines = await fetchAllRows<{
        qty_accepted_base: number | null;
        qty_rejected_base: number | null;
      }>(
        (from, to) =>
          admin
            .from('receipt_lines')
            .select('qty_accepted_base, qty_rejected_base')
            .eq('receipt_id', aggregateId)
            .order('id', { ascending: true })
            .range(from, to),
        { requireList: 'receipt_lines' },
      );
      return receiptPostedPayload({
        purchaseOrderId: receipt.purchase_order_id,
        warehouseId: receipt.warehouse_id,
        receiptNumber: receipt.receipt_number,
        lineCount: lines.length,
        totalAccepted: lines.reduce((s, l) => s + (Number(l.qty_accepted_base) || 0), 0),
        totalRejected: lines.reduce((s, l) => s + (Number(l.qty_rejected_base) || 0), 0),
      });
    }
    case 'return.created':
    case 'return.closed': {
      const ret = await oneRow<{ return_number: string | null; order_request_id: string }>(
        'returns',
        admin
          .from('returns')
          .select('return_number, order_request_id')
          .eq('organization_id', organizationId)
          .eq('id', aggregateId)
          .limit(2),
      );
      if (!ret) return null;
      if (missed.topic === 'return.created') {
        return returnCreatedPayload(aggregateId, ret.return_number, ret.order_request_id);
      }
      const lines = await fetchAllRows<ReturnClosedLine>(
        (from, to) =>
          admin
            .from('return_lines')
            .select(RETURN_CLOSED_LINE_COLUMNS)
            .eq('organization_id', organizationId)
            .eq('return_id', aggregateId)
            .order('id', { ascending: true })
            .range(from, to),
        { requireList: 'return_lines' },
      );
      return returnClosedPayload(
        { orderRequestId: ret.order_request_id, returnNumber: ret.return_number },
        lines,
      );
    }
    default:
      // A topic this web does not rebuild. The run hands the note to the
      // database with no payload, which is what lets the database expire it.
      throw new Error('no payload builder for this topic');
  }
}

/**
 * One run. `opts.deadlineAt` (epoch ms): no note is started at or after it.
 * `opts.clock` is a test seam for the time the deadline is measured against.
 */
export async function recordMissedExportEvents(
  admin: AdminClient,
  opts: { deadlineAt?: number; clock?: () => number } = {},
): Promise<MissedExportRunResult> {
  const result: MissedExportRunResult = { read: 0, queued: 0, expired: 0, dropped: 0, left: 0 };
  const clock = opts.clock ?? Date.now;
  let notes: NoteRow[];
  try {
    const res = await admin
      .from('missed_export_events')
      .select('id, organization_id, topic, aggregate_id')
      .eq('status', 'pending')
      .order('missed_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(MISSED_EXPORT_BATCH);
    if (res.error) {
      if (!tableAbsent(res.error)) {
        void reportError(res.error, { tag: TAG, extra: { reason: 'missed_list_failed' } });
      }
      return result;
    }
    notes = listRows<NoteRow>('missed_export_events', res);
  } catch (err) {
    void reportError(err, { tag: TAG, extra: { reason: 'missed_list_failed' } });
    return result;
  }
  result.read = notes.length;

  for (const [index, note] of notes.entries()) {
    if (opts.deadlineAt !== undefined && clock() >= opts.deadlineAt) {
      result.left += notes.length - index;
      break;
    }
    const missed: MissedExportEvent = {
      id: note.id,
      organizationId: note.organization_id,
      topic: note.topic,
      aggregateId: note.aggregate_id,
    };
    // A record that could not be read is reported and still handed over,
    // with no payload: the database is the only place a note can expire, and
    // it records nothing without a payload. It answers expired or not
    // publishable (settled), or asks for a payload (the note waits).
    let payload: Record<string, unknown> | null = null;
    try {
      payload = await missedExportPayload(admin, missed);
    } catch (err) {
      void reportError(err, {
        tag: TAG,
        organizationId: missed.organizationId,
        extra: { topic: missed.topic, aggregateId: missed.aggregateId, reason: 'missed_read_failed' },
      });
    }
    const outcome = await queueMissedExportEvent(missed, payload);
    if (outcome === 'queued') result.queued += 1;
    else if (outcome === 'expired') result.expired += 1;
    else if (outcome === 'already_recorded' || outcome === 'not_publishable') result.dropped += 1;
    else if (outcome === undefined || outcome === 'payload_required') result.left += 1;
    // 'settled' and 'not_found': another run settled it first; nothing to count.
  }
  return result;
}
