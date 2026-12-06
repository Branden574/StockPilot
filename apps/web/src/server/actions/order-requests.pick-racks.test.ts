import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PICK_RACK_REFUSAL_COPY } from '@stockpilot/core';

import { OrderRequestsService } from '@/server/services/order-requests';

import { completePickingAction } from './order-requests';

/**
 * Complete picking's rack choice (0495), refused before the database: the
 * answer has the database's sentence and the line and rack it is about, as
 * every database refusal does, so the pick screen names the line's item and
 * lands on its racks. Nothing reaches the service.
 */

vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/server/services/order-requests', () => ({
  OrderRequestsService: { forCurrentUser: vi.fn() },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/loaders/inventory-list', () => ({
  revalidateInventoryListForCurrentOrg: vi.fn(async () => true),
}));

const ORDER = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const LINE2 = '33333333-3333-4333-8333-333333333334';
const RACK = '55555555-5555-4555-8555-555555555551';
const RACK2 = '55555555-5555-4555-8555-555555555552';

const svc = { completePicking: vi.fn() };

beforeEach(() => {
  svc.completePicking.mockReset();
  vi.mocked(OrderRequestsService.forCurrentUser).mockResolvedValue(svc as never);
});

describe('completePickingAction: a rack choice refused before the database', () => {
  it('a zero quantity names its line and rack, with the sentence the database uses', async () => {
    const res = await completePickingAction({
      id: ORDER,
      racks: [
        { lineId: LINE, racks: [{ locationId: RACK, quantity: 2 }] },
        {
          lineId: LINE2,
          racks: [
            { locationId: RACK, quantity: 1 },
            { locationId: RACK2, quantity: 0 },
          ],
        },
      ],
    });
    expect(res).toEqual({
      ok: false,
      error: {
        code: 'validation_error',
        message: PICK_RACK_REFUSAL_COPY.pick_rack_quantity_invalid,
        details: { reason: 'pick_rack_quantity_invalid', lineId: LINE2, locationId: RACK2 },
      },
    });
    expect(svc.completePicking).not.toHaveBeenCalled();
  });

  it('a malformed line id has no line to name', async () => {
    const res = await completePickingAction({
      id: ORDER,
      racks: [{ lineId: 'line-1', racks: [{ locationId: RACK, quantity: 1 }] }],
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.details).toEqual({
      reason: 'pick_racks_invalid',
      lineId: null,
      locationId: null,
    });
    expect(svc.completePicking).not.toHaveBeenCalled();
  });
});
