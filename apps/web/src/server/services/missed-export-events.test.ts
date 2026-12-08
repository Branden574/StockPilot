import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, type SupabaseStub } from '@/test/supabase-mock';

/**
 * Security invariant (listed in scripts/security-test.sh).
 *
 * The export drain's run over the events a member action could not record
 * when it happened (docket B85, migration 0528). It reads the notes the
 * database kept, rebuilds each payload from the stored record, in the note's
 * organization, with the builders the actions use, and hands it to the
 * database through the export-event helper. The database function is faked
 * here; supabase/tests/0528_missed_export_event_requeue.test.sql and
 * scripts/db-concurrency/0528_two_runs_one_event.sh hold what it decides.
 * Nothing here calls a connector or reads a connection.
 */

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => holder.client }));

const reportErrorMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError: reportErrorMock }));

import {
  purchaseOrderOrderedPayload,
  receiptPostedPayload,
  returnClosedPayload,
  returnCreatedPayload,
} from '@/server/lib/export-event-payloads';

import {
  MISSED_EXPORT_BATCH,
  missedExportPayload,
  recordMissedExportEvents,
} from './missed-export-events';

const ORG = 'org-noted';
const PO = 'a0a0a0a0-0000-4000-8000-000000000001';
const RECEIPT = 'a0a0a0a0-0000-4000-8000-000000000002';
const RETURN = 'a0a0a0a0-0000-4000-8000-000000000003';
const ORDER = 'a0a0a0a0-0000-4000-8000-000000000004';
const WAREHOUSE = 'a0a0a0a0-0000-4000-8000-000000000005';

type Results = Parameters<typeof makeSupabaseStub>[0];

const note = (id: string, topic: string, aggregateId: string, organizationId = ORG) => ({
  id,
  organization_id: organizationId,
  topic,
  aggregate_id: aggregateId,
});

let admin: SupabaseStub;
function setAdmin(results: Results) {
  admin = makeSupabaseStub(results);
  holder.client = admin.client;
}
const queueCalls = () => admin.rpcCalls.filter((c) => c.name === 'queue_missed_export_event');
const reasons = () =>
  reportErrorMock.mock.calls.map((c) => (c[1] as { extra: { reason: string } }).extra.reason);

beforeEach(() => {
  reportErrorMock.mockClear();
});

describe('recordMissedExportEvents', () => {
  it('a missed event is recorded once: the note is handed to the database with the rebuilt payload', async () => {
    setAdmin({
      'missed_export_events.select': {
        data: [note('n1', 'purchase_order.ordered', PO)],
        error: null,
      },
      'rpc:queue_missed_export_event': { data: 'queued', error: null },
    });
    const result = await recordMissedExportEvents(admin.client as never);
    expect(result).toEqual({ read: 1, queued: 1, expired: 0, dropped: 0, left: 0 });
    expect(queueCalls()).toEqual([
      { name: 'queue_missed_export_event', args: { p_id: 'n1', p_payload: { poId: PO } } },
    ]);
    // The queue's own function is never called from here: the database
    // function records the event itself, in the transaction that settles the note.
    expect(admin.rpcCalls.map((c) => c.name)).toEqual(['queue_missed_export_event']);
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('reads only pending notes, oldest first, a bounded batch', async () => {
    setAdmin({ 'missed_export_events.select': { data: [], error: null } });
    await recordMissedExportEvents(admin.client as never);
    const methods = admin.chains.get('missed_export_events.select')!;
    const args = admin.chainArgs.get('missed_export_events.select')!;
    expect(args[methods.indexOf('eq')]).toEqual(['status', 'pending']);
    expect(args[methods.indexOf('order')]).toEqual(['missed_at', { ascending: true }]);
    expect(args[methods.indexOf('limit')]).toEqual([MISSED_EXPORT_BATCH]);
  });

  it('with no note nothing is recorded: an action that records no event still records none', async () => {
    setAdmin({ 'missed_export_events.select': { data: [], error: null } });
    const result = await recordMissedExportEvents(admin.client as never);
    expect(result).toEqual({ read: 0, queued: 0, expired: 0, dropped: 0, left: 0 });
    expect(admin.rpcCalls).toEqual([]);
    // Only the notes are read: no purchase order, receipt, return or order is scanned for work.
    expect(admin.fromCalls).toEqual(['missed_export_events']);
  });

  it('two runs at once: the run the database answers "settled" records nothing and counts nothing', async () => {
    const notes = { data: [note('n1', 'purchase_order.ordered', PO)], error: null };
    let calls = 0;
    setAdmin({
      'missed_export_events.select': notes,
      // The database settles the note under a row lock: the first call
      // records it, every later one is told it is settled.
      'rpc:queue_missed_export_event': () => ({
        data: (calls += 1) === 1 ? 'queued' : 'settled',
        error: null,
      }),
    });
    const [first, second] = await Promise.all([
      recordMissedExportEvents(admin.client as never),
      recordMissedExportEvents(admin.client as never),
    ]);
    expect([first.queued, second.queued].sort()).toEqual([0, 1]);
    expect(first.dropped + second.dropped + first.left + second.left).toBe(0);
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('an event missed 24 hours ago or more is not recorded: counted as expired and reported', async () => {
    setAdmin({
      'missed_export_events.select': {
        data: [note('old', 'purchase_order.ordered', PO), note('new', 'purchase_order.ordered', RECEIPT)],
        error: null,
      },
      // The database decides by the note's time: 24 h 1 min is expired, 23 h 59 min is recorded.
      'rpc:queue_missed_export_event': (call) => ({
        data: (call.args[0]![0] as { p_id: string }).p_id === 'old' ? 'expired' : 'queued',
        error: null,
      }),
    });
    const result = await recordMissedExportEvents(admin.client as never);
    expect(result).toEqual({ read: 2, queued: 1, expired: 1, dropped: 0, left: 0 });
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
    expect(reportErrorMock.mock.calls[0]![1]).toEqual({
      tag: 'outbox.publish',
      organizationId: ORG,
      extra: { topic: 'purchase_order.ordered', aggregateId: PO, reason: 'missed_expired' },
    });
  });

  it('a cancelled record, and an event recorded in the meantime, are settled without a new event', async () => {
    setAdmin({
      'missed_export_events.select': {
        data: [note('cancelled', 'purchase_order.ordered', PO), note('there', 'purchase_order.ordered', RECEIPT)],
        error: null,
      },
      'rpc:queue_missed_export_event': (call) => ({
        data: (call.args[0]![0] as { p_id: string }).p_id === 'cancelled' ? 'not_publishable' : 'already_recorded',
        error: null,
      }),
    });
    const result = await recordMissedExportEvents(admin.client as never);
    expect(result).toEqual({ read: 2, queued: 0, expired: 0, dropped: 2, left: 0 });
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('a record that is gone is handed over with no payload, for the database to settle', async () => {
    setAdmin({
      'missed_export_events.select': { data: [note('n1', 'receipt.posted', RECEIPT)], error: null },
      'receipts.select': { data: [], error: null },
      'rpc:queue_missed_export_event': { data: 'not_publishable', error: null },
    });
    const result = await recordMissedExportEvents(admin.client as never);
    expect(queueCalls()[0]!.args).toEqual({ p_id: 'n1', p_payload: null });
    expect(result.dropped).toBe(1);
    expect(admin.fromCalls).not.toContain('receipt_lines');
  });

  it('a database without the table (the web deployed first) is as today: nothing read, recorded or reported', async () => {
    for (const code of ['PGRST205', '42P01']) {
      setAdmin({
        'missed_export_events.select': {
          data: null,
          error: { code, message: 'relation "public.missed_export_events" does not exist' },
        },
      });
      const result = await recordMissedExportEvents(admin.client as never);
      expect(result).toEqual({ read: 0, queued: 0, expired: 0, dropped: 0, left: 0 });
      expect(admin.rpcCalls).toEqual([]);
    }
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('a failed read of the notes, or an answer that is no list, is reported and never thrown', async () => {
    setAdmin({
      'missed_export_events.select': { data: null, error: { code: '57014', message: 'timeout' } },
    });
    await expect(recordMissedExportEvents(admin.client as never)).resolves.toMatchObject({ read: 0 });
    setAdmin({ 'missed_export_events.select': { data: null, error: null } });
    await expect(recordMissedExportEvents(admin.client as never)).resolves.toMatchObject({ read: 0 });
    const throwing = { from: () => { throw new Error('fetch failed'); } };
    await expect(recordMissedExportEvents(throwing)).resolves.toMatchObject({ read: 0 });
    expect(reasons()).toEqual(['missed_list_failed', 'missed_list_failed', 'missed_list_failed']);
    expect(admin.rpcCalls).toEqual([]);
  });

  it('a record whose read fails is still handed to the database, with no payload; the other notes are still handled', async () => {
    setAdmin({
      'missed_export_events.select': {
        data: [note('n1', 'receipt.posted', RECEIPT), note('n2', 'purchase_order.ordered', PO)],
        error: null,
      },
      'receipts.select': { data: null, error: { message: 'timeout' } },
      // The database asks for a payload while the note is young: it waits.
      'rpc:queue_missed_export_event': (call) => ({
        data: (call.args[0]![0] as { p_id: string }).p_id === 'n1' ? 'payload_required' : 'queued',
        error: null,
      }),
    });
    const result = await recordMissedExportEvents(admin.client as never);
    expect(result).toEqual({ read: 2, queued: 1, expired: 0, dropped: 0, left: 1 });
    expect(queueCalls().map((c) => c.args)).toEqual([
      { p_id: 'n1', p_payload: null },
      { p_id: 'n2', p_payload: { poId: PO } },
    ]);
    expect(reasons()).toEqual(['missed_read_failed']);
  });

  it('a record whose read keeps failing ends: the database expires its note, or settles it', async () => {
    setAdmin({
      'missed_export_events.select': {
        data: [
          note('old', 'receipt.posted', RECEIPT),
          note('gone', 'return.closed', RETURN),
          note('later', 'order.problem', ORDER),
        ],
        error: null,
      },
      'receipts.select': { data: null, error: { message: 'timeout' } },
      'returns.select': { data: null, error: { message: 'timeout' } },
      'rpc:queue_missed_export_event': (call) => {
        const id = (call.args[0]![0] as { p_id: string }).p_id;
        return { data: id === 'gone' ? 'not_publishable' : 'expired', error: null };
      },
    });
    const result = await recordMissedExportEvents(admin.client as never);
    expect(result).toEqual({ read: 3, queued: 0, expired: 2, dropped: 1, left: 0 });
    // No payload is ever made up for a record that was not read.
    expect(queueCalls().map((c) => c.args)).toEqual([
      { p_id: 'old', p_payload: null },
      { p_id: 'gone', p_payload: null },
      { p_id: 'later', p_payload: null },
    ]);
    expect(reasons()).toEqual([
      'missed_read_failed',
      'missed_expired',
      'missed_read_failed',
      'missed_read_failed',
      'missed_expired',
    ]);
  });

  it('an answer that is not known leaves the note for the next run', async () => {
    setAdmin({
      'missed_export_events.select': { data: [note('n1', 'purchase_order.ordered', PO)], error: null },
      'rpc:queue_missed_export_event': { data: null, error: { message: 'Invalid API key' } },
    });
    const result = await recordMissedExportEvents(admin.client as never);
    expect(result).toEqual({ read: 1, queued: 0, expired: 0, dropped: 0, left: 1 });
    expect(reasons()).toEqual(['missed_write_failed']);
  });

  it('no note is started at or after the deadline; the rest wait', async () => {
    setAdmin({
      'missed_export_events.select': {
        data: [
          note('n1', 'purchase_order.ordered', PO),
          note('n2', 'purchase_order.ordered', RECEIPT),
          note('n3', 'purchase_order.ordered', RETURN),
        ],
        error: null,
      },
      'rpc:queue_missed_export_event': { data: 'queued', error: null },
    });
    const times = [0, 100];
    const result = await recordMissedExportEvents(admin.client as never, {
      deadlineAt: 100,
      clock: () => times.shift() ?? 100,
    });
    expect(result).toEqual({ read: 3, queued: 1, expired: 0, dropped: 0, left: 2 });
    expect(queueCalls()).toHaveLength(1);
  });
});

describe('missedExportPayload: the payload the action would have sent, from the stored record', () => {
  const missed = (topic: string, aggregateId: string, organizationId = ORG) => ({
    id: 'n1',
    organizationId,
    topic,
    aggregateId,
  });
  const eqs = (key: string) => {
    const methods = admin.chains.get(key)!;
    const args = admin.chainArgs.get(key)!;
    return methods.flatMap((m, i) => (m === 'eq' ? [args[i]] : []));
  };

  it('purchase_order.ordered: the builder the action uses, with nothing read', async () => {
    setAdmin({});
    await expect(missedExportPayload(admin.client as never, missed('purchase_order.ordered', PO))).resolves.toEqual(
      purchaseOrderOrderedPayload(PO),
    );
    expect(admin.fromCalls).toEqual([]);
  });

  it('receipt.posted: the receipt and its lines, read in the note organization', async () => {
    setAdmin({
      'receipts.select': {
        data: [{ purchase_order_id: PO, warehouse_id: WAREHOUSE, receipt_number: 'RCV-000007' }],
        error: null,
      },
      'receipt_lines.select': {
        data: [
          { qty_accepted_base: 5, qty_rejected_base: 1 },
          { qty_accepted_base: '2.5', qty_rejected_base: 0 },
        ],
        error: null,
      },
    });
    const payload = await missedExportPayload(admin.client as never, missed('receipt.posted', RECEIPT));
    expect(payload).toEqual(
      receiptPostedPayload({
        purchaseOrderId: PO,
        warehouseId: WAREHOUSE,
        receiptNumber: 'RCV-000007',
        lineCount: 2,
        totalAccepted: 7.5,
        totalRejected: 1,
      }),
    );
    expect(eqs('receipts.select')).toEqual([
      ['organization_id', ORG],
      ['id', RECEIPT],
    ]);
    expect(eqs('receipt_lines.select')).toEqual([['receipt_id', RECEIPT]]);
  });

  it('return.created: the return number and its order, naming no person', async () => {
    setAdmin({
      'returns.select': {
        data: [{ return_number: 'RMA-000003', order_request_id: ORDER }],
        error: null,
      },
    });
    const payload = await missedExportPayload(admin.client as never, missed('return.created', RETURN));
    expect(payload).toEqual(returnCreatedPayload(RETURN, 'RMA-000003', ORDER));
    expect(payload).toEqual({ returnId: RETURN, returnNumber: 'RMA-000003', orderRequestId: ORDER });
    expect(eqs('returns.select')).toEqual([
      ['organization_id', ORG],
      ['id', RETURN],
    ]);
    expect(admin.fromCalls).toEqual(['returns']);
  });

  it('return.closed: the lines and their total to the cent, as the close computes it', async () => {
    const lines = [
      { quantity: 2, order_request_line: { unit_cost_at_request: 1.005 } },
      { quantity: 1, order_request_line: [{ unit_cost_at_request: 3 }] },
      { quantity: 4, order_request_line: null },
    ];
    setAdmin({
      'returns.select': {
        data: [{ return_number: 'RMA-000004', order_request_id: ORDER }],
        error: null,
      },
      'return_lines.select': { data: lines, error: null },
    });
    const payload = await missedExportPayload(admin.client as never, missed('return.closed', RETURN));
    expect(payload).toEqual(
      returnClosedPayload({ orderRequestId: ORDER, returnNumber: 'RMA-000004' }, lines),
    );
    expect(payload).toEqual({
      orderRequestId: ORDER,
      returnNumber: 'RMA-000004',
      lineCount: 3,
      total: 5.01,
    });
    expect(eqs('return_lines.select')).toEqual([
      ['organization_id', ORG],
      ['return_id', RETURN],
    ]);
  });

  it('a record of another organization is not found: the read is held to the note organization', async () => {
    setAdmin({ 'returns.select': { data: [], error: null } });
    await expect(
      missedExportPayload(admin.client as never, missed('return.closed', RETURN, 'org-other')),
    ).resolves.toBeNull();
    expect(eqs('returns.select')[0]).toEqual(['organization_id', 'org-other']);
  });

  it('a failed read, or an answer that is no list, throws (the note waits), and so does a topic with no builder', async () => {
    setAdmin({ 'receipts.select': { data: null, error: { message: 'timeout' } } });
    await expect(missedExportPayload(admin.client as never, missed('receipt.posted', RECEIPT))).rejects.toThrow();
    setAdmin({ 'returns.select': { data: null, error: null } });
    await expect(missedExportPayload(admin.client as never, missed('return.created', RETURN))).rejects.toThrow();
    setAdmin({});
    await expect(missedExportPayload(admin.client as never, missed('order.problem', ORDER))).rejects.toThrow();
  });
});
