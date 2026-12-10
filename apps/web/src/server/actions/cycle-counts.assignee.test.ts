import { beforeEach, describe, expect, it, vi } from 'vitest';

const currentAssignee = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/loaders/inventory-list', () => ({ revalidateInventoryListForCurrentOrg: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/services/cycle-counts', () => ({
  CycleCountsService: { forCurrentUser: vi.fn(async () => ({ currentAssignee })) },
}));

import { ServiceError } from '@/server/services/context';

import { cycleCountAssigneeAction } from './cycle-counts';

// Made-up ids only (public repository).
const CC = '0f140000-0000-4000-8000-0000000000c1';
const DANA = '0f140000-0000-4000-8000-0000000000d1';

beforeEach(() => vi.clearAllMocks());

// The panel after a filtered start asks who holds the count after an
// assignment that failed or got no answer (REVIEW-1031).
describe('cycleCountAssigneeAction', () => {
  it('answers who holds the count', async () => {
    currentAssignee.mockResolvedValue(DANA);
    await expect(cycleCountAssigneeAction({ id: CC })).resolves.toEqual({
      ok: true,
      data: { assignedTo: DANA },
    });
    expect(currentAssignee).toHaveBeenCalledWith(CC);
  });

  it('answers null for nobody', async () => {
    currentAssignee.mockResolvedValue(null);
    await expect(cycleCountAssigneeAction({ id: CC })).resolves.toEqual({
      ok: true,
      data: { assignedTo: null },
    });
  });

  it('refuses an id that is not a uuid before the service', async () => {
    const res = await cycleCountAssigneeAction({ id: 'nope' });
    expect(res.ok).toBe(false);
    expect(currentAssignee).not.toHaveBeenCalled();
  });

  it("passes the service's refusal on", async () => {
    currentAssignee.mockRejectedValue(new ServiceError('forbidden', 'No.'));
    const res = await cycleCountAssigneeAction({ id: CC });
    expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});
