import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { ServiceError } from '@/server/services/context';
import { OrderRequestsService } from '@/server/services/order-requests';

import { POST } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/server/services/order-requests', () => ({ OrderRequestsService: vi.fn() }));
vi.mock('@/server/loaders/inventory-list', () => ({ revalidateInventoryList: vi.fn() }));
vi.mock('@/server/services/lib/orders-catalog-expiry', () => ({ expireOrdersCatalogAfterOrderWrite: vi.fn() }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));

/**
 * complete_picking with the racks the picker chose (0495): the phone sends
 * `racks` with the transition; left out, completion is exactly as before.
 * Invented ids only.
 */

const completePicking = vi.fn();
const approve = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  completePicking.mockReset();
  approve.mockReset();
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, resetAt: 0 } as never);
  vi.mocked(withApiContext).mockResolvedValue({ userId: 'u1', organizationId: 'o1' } as never);
  vi.mocked(OrderRequestsService).mockImplementation(function () {
    return { completePicking, approve } as unknown as InstanceType<typeof OrderRequestsService>;
  });
});

const ORDER = '11111111-1111-4111-8111-111111111111';
const LINE = '22222222-2222-4222-8222-222222222222';
const RACK = '33333333-3333-4333-8333-333333333333';
const params = Promise.resolve({ id: ORDER });

function req(body: unknown) {
  return new NextRequest(`http://localhost/api/v1/orders/${ORDER}/transition`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

describe('POST /api/v1/orders/[id]/transition — complete_picking with racks', () => {
  it('no racks: the service is asked exactly as before', async () => {
    completePicking.mockResolvedValueOnce({ id: ORDER, status: 'picking_complete' });
    const res = await POST(req({ action: 'complete_picking' }), { params });
    expect(res.status).toBe(200);
    expect(completePicking).toHaveBeenCalledWith(ORDER, undefined);
  });

  it('hands the racks on', async () => {
    completePicking.mockResolvedValueOnce({ id: ORDER, status: 'picking_complete' });
    const racks = [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 2 }] }];
    const res = await POST(req({ action: 'complete_picking', racks }), { params });
    expect(res.status).toBe(200);
    expect(completePicking).toHaveBeenCalledWith(ORDER, racks);
  });

  it('hands fractional quantities on exactly, at four decimal places', async () => {
    completePicking.mockResolvedValueOnce({ id: ORDER, status: 'picking_complete' });
    const RACK2 = '44444444-4444-4444-8444-444444444445';
    const racks = [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 0.7 }, { locationId: RACK2, quantity: 0.3 }] }];
    const res = await POST(req({ action: 'complete_picking', racks }), { params });
    expect(res.status).toBe(200);
    expect(completePicking).toHaveBeenCalledWith(ORDER, racks);
  });

  it('400 for a malformed choice, before the service', async () => {
    for (const racks of [
      [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 0 }] }],
      // 1 - 0.7 is 0.30000000000000004: more than four decimal places.
      [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 1 - 0.7 }] }],
      [{ lineId: LINE, racks: [] }],
      [{ lineId: 'line', racks: [{ locationId: RACK, quantity: 1 }] }],
      'RC-A',
    ]) {
      const res = await POST(req({ action: 'complete_picking', racks }), { params });
      expect(res.status).toBe(400);
    }
    expect(completePicking).not.toHaveBeenCalled();
  });

  it("a zero quantity is 400 with the database's sentence and its line and rack, so a screen names the item", async () => {
    const res = await POST(
      req({ action: 'complete_picking', racks: [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 0 }] }] }),
      { params },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'validation_error',
      message: 'Each rack needs a quantity above zero, with at most four decimal places.',
      details: { reason: 'pick_rack_quantity_invalid', lineId: LINE, locationId: RACK },
    });
    expect(completePicking).not.toHaveBeenCalled();
  });

  it('400 when racks ride on another action', async () => {
    const res = await POST(
      req({ action: 'approve', racks: [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 1 }] }] }),
      { params },
    );
    expect(res.status).toBe(400);
    expect(approve).not.toHaveBeenCalled();
  });

  it('a refused choice keeps its status, sentence and details (409 for a rack that holds less)', async () => {
    completePicking.mockRejectedValueOnce(
      new ServiceError('conflict', 'A rack you chose holds 2, less than the 3 you chose from it.', {
        reason: 'pick_rack_short',
        lineId: LINE,
        locationId: RACK,
      }),
    );
    const res = await POST(
      req({ action: 'complete_picking', racks: [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 3 }] }] }),
      { params },
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('conflict');
    expect(body.details).toMatchObject({ reason: 'pick_rack_short', lineId: LINE, locationId: RACK });
  });

  it('a line this warehouse cannot cover (0496) is 409 with its sentence and numbers', async () => {
    const ITEM = '55555555-5555-4555-8555-555555555555';
    completePicking.mockRejectedValueOnce(
      new ServiceError(
        'conflict',
        'Pen, black: This warehouse has only 2 to pick, and this pick needs 5. Transfer stock in from another warehouse, or pick fewer.',
        { reason: 'pick_short_in_warehouse', itemId: ITEM, lineId: LINE, available: 2, picking: 5, staging: 0 },
      ),
    );
    const res = await POST(req({ action: 'complete_picking' }), { params });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('conflict');
    expect(body.message).toMatch(/^Pen, black: This warehouse has only 2 to pick, and this pick needs 5\./);
    expect(body.details).toEqual({
      reason: 'pick_short_in_warehouse',
      itemId: ITEM,
      lineId: LINE,
      available: 2,
      picking: 5,
      staging: 0,
    });
  });
});
