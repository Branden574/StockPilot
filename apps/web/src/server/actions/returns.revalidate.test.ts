import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Which pages a return refreshes when stock moves. Processing a return
 * restocks its lines to Staging by default, and cancelling a replacement that
 * was already picked or staged sends the picked batch back to Staging, so both
 * refresh the Staging page. That page is /dashboard/inventory/staging;
 * /dashboard/staging is no page.
 */

const runSteps = vi.fn();
const cancelReplacement = vi.fn();
const workbench = vi.fn(async () => ({}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/loaders/inventory-list', () => ({
  revalidateInventoryListForCurrentOrg: vi.fn(async () => {}),
}));
vi.mock('@/server/services/returns', () => ({
  RMAService: {
    forCurrentUser: vi.fn(async () => ({ runSteps, cancelReplacement, workbench })),
  },
}));
vi.mock('@/server/services/shipping', () => ({ ShippingService: {} }));

import { revalidatePath } from 'next/cache';

import { cancelReturnReplacementAction, runReturnStepsAction } from './returns';

const RETURN_ID = '00000000-0000-4000-8000-0000000000a1';
const STAGING = '/dashboard/inventory/staging';

describe('return actions refresh the Staging page that exists', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('a processed return refreshes Staging', async () => {
    runSteps.mockResolvedValue({
      ran: [{ step: 'process', outcome: 'done' }],
      workbench: {},
    });
    const res = await runReturnStepsAction({ id: RETURN_ID, body: { steps: ['process'] } });
    expect(res.ok).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith(STAGING);
    expect(revalidatePath).not.toHaveBeenCalledWith('/dashboard/staging');
  });

  it('a return that did not process leaves Staging alone', async () => {
    runSteps.mockResolvedValue({
      ran: [{ step: 'receive', outcome: 'done' }],
      workbench: {},
    });
    await runReturnStepsAction({ id: RETURN_ID, body: { steps: ['receive'] } });
    expect(revalidatePath).not.toHaveBeenCalledWith(STAGING);
  });

  it('a cancelled replacement whose picked stock went back refreshes Staging', async () => {
    cancelReplacement.mockResolvedValue({ drawn: true, cancelledOrderId: null });
    const res = await cancelReturnReplacementAction({
      id: RETURN_ID,
      body: { expectedRevision: 1, reason: 'Sample reason' },
    });
    expect(res.ok).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith(STAGING);
    expect(revalidatePath).not.toHaveBeenCalledWith('/dashboard/staging');
  });
});
