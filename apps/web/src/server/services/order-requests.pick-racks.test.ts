import { describe, expect, it, vi } from 'vitest';

import { PICK_RACK_REFUSAL_COPY, type ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/warehouse', () => ({ assertWarehouseAccess: vi.fn() }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));

import { audit } from './audit';
import { OrderRequestsService } from './order-requests';

/**
 * The picker confirms or changes the rack at pick time (0495): Complete
 * picking sends the chosen racks to complete_picking_with_racks, and nothing
 * else changes when none were chosen; each refusal of a choice answers its own
 * sentence and code; the pick screen's read maps pick_rack_options.
 * Invented ids only.
 */

const ORDER = '11111111-1111-4111-8111-111111111111';
const LINE = '22222222-2222-4222-8222-222222222222';
const RACK = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';

function svc(stub: ReturnType<typeof makeSupabaseStub>) {
  return new (OrderRequestsService as unknown as new (ctx: unknown) => OrderRequestsService)(
    makeServiceContext(stub.client, { role: 'admin', enabledModules: new Set<ModuleId>(['orders']) }),
  );
}

function stub(rpc: Record<string, { data: unknown; error: { message: string; code?: string; details?: string } | null }>) {
  return makeSupabaseStub({
    'order_requests.select.maybeSingle': { data: { id: ORDER, warehouse_id: 'wh-1', status: 'picking_in_progress' }, error: null },
    'order_request_lines.select': { data: [], error: null },
    ...Object.fromEntries(Object.entries(rpc).map(([k, v]) => [`rpc:${k}`, v])),
  });
}

describe('completePicking', () => {
  it('no racks, or an empty list, is complete_picking exactly (and no racks in the audit)', async () => {
    for (const racks of [undefined, null, [], [{ lineId: LINE, racks: [] }]]) {
      vi.mocked(audit).mockClear();
      const s = stub({ complete_picking: { data: { id: ORDER, status: 'picking_complete' }, error: null } });
      await svc(s).completePicking(ORDER, racks);
      expect(s.rpcCalls).toEqual([{ name: 'complete_picking', args: { p_order_id: ORDER } }]);
      expect(vi.mocked(audit).mock.calls[0]?.[0]).toEqual({
        event: 'order.picking_complete',
        entityType: 'order_request',
        entityId: ORDER,
      });
    }
  });

  it('chosen racks go to complete_picking_with_racks, and the audit row names them (ids and quantities)', async () => {
    vi.mocked(audit).mockClear();
    const s = stub({ complete_picking_with_racks: { data: { id: ORDER, status: 'picking_complete' }, error: null } });
    await svc(s).completePicking(ORDER, [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 3 }] }]);
    expect(s.rpcCalls).toEqual([
      {
        name: 'complete_picking_with_racks',
        args: { p_order_id: ORDER, p_racks: [{ line_id: LINE, racks: [{ location_id: RACK, quantity: 3 }] }] },
      },
    ]);
    expect(vi.mocked(audit).mock.calls[0]?.[0]).toEqual({
      event: 'order.picking_complete',
      entityType: 'order_request',
      entityId: ORDER,
      extra: { racks: [{ line_id: LINE, racks: [{ location_id: RACK, quantity: 3 }] }] },
    });
  });

  it.each([
    ['pick_rack_short', 'conflict'],
    ['pick_rack_not_holding', 'conflict'],
    ['pick_racks_sum_mismatch', 'validation_error'],
    ['pick_rack_wrong_warehouse', 'validation_error'],
    ['pick_rack_staging', 'validation_error'],
    ['pick_rack_not_found', 'validation_error'],
    ['pick_racks_invalid', 'validation_error'],
  ] as const)('%s answers %s with its sentence and the line', async (code, kind) => {
    const s = stub({
      complete_picking_with_racks: {
        data: null,
        error: { code: 'P0001', message: code, details: JSON.stringify({ line_id: LINE, location_id: RACK }) },
      },
    });
    const e = await svc(s)
      .completePicking(ORDER, [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 3 }] }])
      .catch((x: unknown) => x);
    expect(e).toMatchObject({
      code: kind,
      message: PICK_RACK_REFUSAL_COPY[code],
      details: { reason: code, lineId: LINE, locationId: RACK },
    });
  });

  it('fills in the numbers the database gave', async () => {
    const s = stub({
      complete_picking_with_racks: {
        data: null,
        error: { code: 'P0001', message: 'pick_rack_short', details: JSON.stringify({ holds: 2, chosen: 3, line_id: LINE, location_id: RACK }) },
      },
    });
    const e = await svc(s)
      .completePicking(ORDER, [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 3 }] }])
      .catch((x: unknown) => x);
    expect((e as Error).message).toBe(
      'A rack you chose holds 2, less than the 3 you chose from it. Reload the page to see what it holds now.',
    );
  });
});

describe('pickRackOptions', () => {
  it('reads pick_rack_options after the order, and hands on numbers', async () => {
    const s = stub({
      pick_rack_options: {
        data: [
          {
            line_id: LINE,
            item_id: ITEM,
            location_id: RACK,
            location_name: 'RC-A',
            location_kind: 'rack',
            parent_name: null,
            quantity: '4.0000',
            list_order: 1,
            suggested_for: '6.0000',
            suggested_take: '2.5000',
            unlisted_take: '3.5000',
          },
        ],
        error: null,
      },
    });
    const out = await svc(s).pickRackOptions(ORDER);
    expect(s.rpcCalls).toEqual([{ name: 'pick_rack_options', args: { p_order_id: ORDER } }]);
    expect(out).toEqual([
      {
        lineId: LINE,
        itemId: ITEM,
        locationId: RACK,
        locationName: 'RC-A',
        locationKind: 'rack',
        parentName: null,
        quantity: 4,
        listOrder: 1,
        suggestedFor: 6,
        suggestedTake: 2.5,
        unlistedTake: 3.5,
      },
    ]);
  });

  it('an order the database cannot find is not_found; a fault is internal with no database text', async () => {
    const nf = await svc(stub({ pick_rack_options: { data: null, error: { code: 'P0002', message: 'order_request_not_found' } } }))
      .pickRackOptions(ORDER)
      .catch((x: unknown) => x);
    expect(nf).toMatchObject({ code: 'not_found' });
    const fault = await svc(stub({ pick_rack_options: { data: null, error: { code: 'XX000', message: 'relation "locations" secret' } } }))
      .pickRackOptions(ORDER)
      .catch((x: unknown) => x);
    expect(fault).toMatchObject({ code: 'internal_error' });
    expect((fault as Error).message).not.toMatch(/locations|secret/);
  });
});
