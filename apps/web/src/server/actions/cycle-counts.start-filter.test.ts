import { beforeEach, describe, expect, it, vi } from 'vitest';

const start = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/loaders/inventory-list', () => ({ revalidateInventoryListForCurrentOrg: vi.fn() }));
vi.mock('@/server/services/cycle-counts', () => ({
  CycleCountsService: { forCurrentUser: vi.fn(async () => ({ start })) },
}));

import { startCycleCountAction } from './cycle-counts';

const WH = '0f140000-0000-4000-8000-0000000000a1';
const KEY = '0f140000-0000-4000-8000-00000000c0de';
const ITEM = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  vi.clearAllMocks();
  start.mockResolvedValue({ id: 'cc-1', lineCount: 1, skipped: 0, assignedTo: null });
});

describe('startCycleCountAction: filtered counts (F14)', () => {
  it('passes a filter start to the service', async () => {
    const res = await startCycleCountAction({
      scope: 'filter',
      filter: { warehouseId: WH, types: 'items', below: 5 },
      notes: null,
      assignedTo: null,
      idempotencyKey: KEY,
    });
    expect(res.ok).toBe(true);
    expect(start).toHaveBeenCalledWith({
      scope: 'filter',
      filter: { warehouseId: WH, types: 'items', below: 5 },
      notes: null,
      assignedTo: null,
      idempotencyKey: KEY,
    });
  });

  it('refuses a filter start with no retry key or a bad threshold, before the service', async () => {
    for (const input of [
      { scope: 'filter', filter: { warehouseId: WH, types: 'items', below: 5 } },
      { scope: 'filter', filter: { warehouseId: WH, types: 'items', below: 0 }, idempotencyKey: KEY },
      { scope: 'filter', filter: { warehouseId: WH, types: 'items', below: 2.5 }, idempotencyKey: KEY },
    ]) {
      const res = await startCycleCountAction(input as never);
      expect(res.ok).toBe(false);
    }
    expect(start).not.toHaveBeenCalled();
  });
});

describe('startCycleCountAction: old request bodies are unchanged', () => {
  it('a body with no scope is still a whole-warehouse start', async () => {
    await startCycleCountAction({ warehouseId: WH });
    expect(start).toHaveBeenCalledWith({ scope: 'warehouse', warehouseId: WH });
  });

  it('a selection is passed on as before', async () => {
    await startCycleCountAction({ scope: 'selection', warehouseId: null, itemIds: [ITEM], assignedTo: null });
    expect(start).toHaveBeenCalledWith({ scope: 'selection', warehouseId: null, itemIds: [ITEM], assignedTo: null });
  });

  it('an empty selection still says its own sentence', async () => {
    const res = await startCycleCountAction({ scope: 'selection', warehouseId: null, itemIds: [] });
    expect(res).toMatchObject({ ok: false, error: { message: 'Pick at least one item to count.' } });
  });

  it('an empty group still says its own sentence', async () => {
    const res = await startCycleCountAction({ scope: 'group', warehouseId: null, groupIds: [] });
    expect(res).toMatchObject({ ok: false, error: { message: 'Pick at least one product group to count.' } });
  });

  it('filter fields on an old body are dropped', async () => {
    await startCycleCountAction({
      scope: 'warehouse',
      warehouseId: WH,
      filter: { warehouseId: WH, types: 'books', below: 1 },
      idempotencyKey: KEY,
    } as never);
    expect(start).toHaveBeenCalledWith({ scope: 'warehouse', warehouseId: WH });
  });
});
