import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B158 (r): a kit handed out from its own page without naming the event does
 * not count as the event's hand-out, so completing the event hands the kit out
 * a second time (lab walk w603w X3). The event's page warns before completing.
 * ScheduleService.get() says so in `kitHandedOutWithoutEvent`: true when the
 * event is in progress with a kit, quantity and kit warehouse, has no hand-out
 * of its own, and the same kit was handed out with no event named since the
 * event was made. It is for display: a failed read is reported and reads
 * false. Made-up data only.
 */

const h = vi.hoisted(() => ({ reportDegradedRead: vi.fn() }));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('./lib/fetch-by-ids', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/fetch-by-ids')>()),
  reportDegradedRead: h.reportDegradedRead,
}));

import { DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

import {
  callArgs,
  makeServiceContext,
  makeSupabaseStub,
  type MockCall,
} from '@/test/supabase-mock';

import { ScheduleService } from './schedule';

const EVENT = 'e1e1e1e1-0000-4000-8000-000000000501';
const KIT = 'd4d4d4d4-0000-4000-8000-000000000505';
const KIT_WAREHOUSE = 'b2b2b2b2-0000-4000-8000-000000000503';
const CREATED = '2026-11-01T00:00:00.000Z';

type Row = Record<string, unknown>;

function eventRow(over: Row = {}): Row {
  return {
    id: EVENT,
    organization_id: 'org-test',
    title: 'Library open day',
    starts_at: '2026-12-04T17:00:00.000Z',
    ends_at: null,
    all_day: false,
    location_text: null,
    warehouse_id: null,
    requester_name: null,
    details: null,
    status: 'in_progress',
    bundle_id: KIT,
    bundle_quantity: 2,
    bundle_warehouse_id: KIT_WAREHOUSE,
    order_request_id: null,
    created_by: null,
    updated_by: null,
    created_at: CREATED,
    updated_at: CREATED,
    deleted_users: null,
    warehouse: null,
    ...over,
  };
}

/**
 * `ownHandOut`: the event has a bundle_distributions row of its own.
 * `elsewhere`: what the read of hand-outs with no event answers.
 */
function service(opts: {
  row?: Row;
  ownHandOut?: boolean;
  elsewhere?: { data: unknown; error: { message: string } | null };
}) {
  const reads: MockCall[] = [];
  const stub = makeSupabaseStub({
    'schedule_events.select': { data: opts.row ?? eventRow(), error: null },
    'bundle_distributions.select': (call: MockCall) => {
      const isOwn = call.methods.some(
        (m, i) => m === 'eq' && call.args[i]?.[0] === 'schedule_event_id',
      );
      if (isOwn) {
        return {
          data: opts.ownHandOut ? [{ bundle_id: KIT, quantity: 2, warehouse_id: KIT_WAREHOUSE }] : [],
          error: null,
        };
      }
      reads.push(call);
      return (opts.elsewhere ?? { data: [], error: null }) as never;
    },
  });
  const ctx = makeServiceContext(stub.client, {
    role: 'manager',
    enabledModules: new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'schedule' as ModuleId]),
  });
  return { svc: new ScheduleService(ctx as never), reads };
}

beforeEach(() => vi.clearAllMocks());

describe('ScheduleService.get: kitHandedOutWithoutEvent', () => {
  it('is true when the kit was handed out with no event named since the event was made', async () => {
    const { svc, reads } = service({ elsewhere: { data: [{ id: 'dist-1' }], error: null } });
    const event = await svc.get(EVENT);
    expect(event.kitHandedOutWithoutEvent).toBe(true);
    expect(reads).toHaveLength(1);
    const read = reads[0]!;
    expect(callArgs(read, 'eq')).toEqual(['organization_id', 'org-test']);
    expect(read.args.filter((_, i) => read.methods[i] === 'eq')).toContainEqual([
      'bundle_id',
      KIT,
    ]);
    expect(callArgs(read, 'is')).toEqual(['schedule_event_id', null]);
    expect(callArgs(read, 'gte')).toEqual(['distributed_at', CREATED]);
  });

  it('is false when no such hand-out was made', async () => {
    const { svc } = service({});
    expect((await svc.get(EVENT)).kitHandedOutWithoutEvent).toBe(false);
  });

  it.each([
    ['the event is not in progress', { row: eventRow({ status: 'scheduled' }) }],
    ['the event is completed', { row: eventRow({ status: 'completed' }) }],
    ['the event has no kit', { row: eventRow({ bundle_id: null, bundle_quantity: null, bundle_warehouse_id: null }) }],
    ['the event has its own hand-out', { ownHandOut: true }],
  ])('is false, with no read, when %s', async (_label, opts) => {
    const { svc, reads } = service({
      ...opts,
      elsewhere: { data: [{ id: 'dist-1' }], error: null },
    });
    expect((await svc.get(EVENT)).kitHandedOutWithoutEvent).toBe(false);
    expect(reads).toEqual([]);
  });

  it('a failed read is reported and reads false', async () => {
    const { svc } = service({ elsewhere: { data: null, error: { message: 'timeout' } } });
    expect((await svc.get(EVENT)).kitHandedOutWithoutEvent).toBe(false);
    expect(h.reportDegradedRead).toHaveBeenCalledWith(
      'schedule.kit_handed_out_without_event',
      expect.anything(),
      expect.anything(),
    );
  });
});
