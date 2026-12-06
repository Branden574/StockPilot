import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getPickRackOptions, transitionOrder } from './orders-api';
import { pickCompleteBody, PickRacksShapeError } from './pick-racks';

// ./api reaches for expo-constants, AsyncStorage and the Supabase client at
// import time; hoisted mock as in orders-api.hold.test.ts.
const apiMock = vi.hoisted(() => ({ api: vi.fn(async (..._args: unknown[]) => ({}) as unknown) }));
vi.mock('./api', () => apiMock);

beforeEach(() => apiMock.api.mockReset());

const ORDER = '0c000000-0000-0000-0000-000000000001';
const LINE = '0c000000-0000-0000-0000-0000000000a1';
const RACK = '0c000000-0000-0000-0000-0000000000d1';

describe('the racks for a pick (GET /api/v1/orders/<id>/pick-racks)', () => {
  it('reads the route the web pick screen reads, and its rows', async () => {
    const row = {
      lineId: LINE,
      itemId: '0c000000-0000-0000-0000-0000000000e1',
      locationId: RACK,
      locationName: 'RC-A',
      locationKind: 'rack',
      parentName: null,
      quantity: 4,
      listOrder: 1,
      suggestedFor: 4,
      suggestedTake: 4,
      unlistedTake: 0,
    };
    apiMock.api.mockResolvedValueOnce({ racks: [row] });
    await expect(getPickRackOptions(ORDER)).resolves.toEqual([row]);
    expect(apiMock.api).toHaveBeenCalledWith(`/api/v1/orders/${ORDER}/pick-racks`);
  });

  it('an answer it cannot read throws (the pick then goes on with no rack choice)', async () => {
    apiMock.api.mockResolvedValueOnce({ order: {} });
    await expect(getPickRackOptions(ORDER)).rejects.toBeInstanceOf(PickRacksShapeError);
  });

  it('a refusal or no connection throws as the api client throws it', async () => {
    apiMock.api.mockRejectedValueOnce(new Error('Network request failed'));
    await expect(getPickRackOptions(ORDER)).rejects.toThrow('Network request failed');
  });
});

describe('Complete picking with racks (POST .../transition)', () => {
  it('sends the racks chosen with complete_picking', async () => {
    apiMock.api.mockResolvedValueOnce({ order: {} });
    await transitionOrder(
      ORDER,
      pickCompleteBody([{ lineId: LINE, racks: [{ locationId: RACK, quantity: 3 }] }]),
    );
    expect(apiMock.api).toHaveBeenCalledWith(`/api/v1/orders/${ORDER}/transition`, {
      method: 'POST',
      body: {
        action: 'complete_picking',
        racks: [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 3 }] }],
      },
    });
  });

  it('with no racks chosen the request is exactly what it was before', async () => {
    apiMock.api.mockResolvedValueOnce({ order: {} });
    await transitionOrder(ORDER, pickCompleteBody([]));
    expect(apiMock.api).toHaveBeenCalledWith(`/api/v1/orders/${ORDER}/transition`, {
      method: 'POST',
      body: { action: 'complete_picking' },
    });
  });
});
