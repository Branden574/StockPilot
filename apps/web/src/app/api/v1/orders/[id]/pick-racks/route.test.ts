import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { withApiContext } from '@/lib/auth/api-context';
import { OrderRequestsService } from '@/server/services/order-requests';

import { GET } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/server/services/order-requests', () => ({ OrderRequestsService: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

const pickRackOptions = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  pickRackOptions.mockReset();
  vi.mocked(OrderRequestsService).mockImplementation(function () {
    return { pickRackOptions } as unknown as InstanceType<typeof OrderRequestsService>;
  });
});

const ORDER = '11111111-1111-4111-8111-111111111111';
const req = () => new NextRequest(`http://localhost/api/v1/orders/${ORDER}/pick-racks`);

describe('GET /api/v1/orders/[id]/pick-racks', () => {
  it('401 when signed out', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    const res = await GET(req(), { params: Promise.resolve({ id: ORDER }) });
    expect(res.status).toBe(401);
    expect(pickRackOptions).not.toHaveBeenCalled();
  });

  it('400 on a malformed id, before anything is read', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce({ userId: 'u1', organizationId: 'o1' } as never);
    const res = await GET(req(), { params: Promise.resolve({ id: 'nope' }) });
    expect(res.status).toBe(400);
    expect(pickRackOptions).not.toHaveBeenCalled();
  });

  it('answers the racks in the order the service gives them', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce({ userId: 'u1', organizationId: 'o1' } as never);
    const racks = [{ lineId: 'l1', locationId: 'r1', listOrder: 1 }];
    pickRackOptions.mockResolvedValueOnce(racks);
    const res = await GET(req(), { params: Promise.resolve({ id: ORDER }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ racks });
    expect(pickRackOptions).toHaveBeenCalledWith(ORDER);
  });

  it('a refusal keeps its status: 404 for an order the caller cannot open', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce({ userId: 'u1', organizationId: 'o1' } as never);
    const { ServiceError } = await import('@/server/services/context');
    pickRackOptions.mockRejectedValueOnce(new ServiceError('not_found', 'Order request not found'));
    const res = await GET(req(), { params: Promise.resolve({ id: ORDER }) });
    expect(res.status).toBe(404);
  });
});
