import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * forcedWarehouseForPage answers forcedWarehouseId's own decision as a value,
 * so a form page shows a sentence instead of throwing into the dashboard error
 * card. It never decides anything itself.
 */

const forced = vi.hoisted(() => vi.fn());
vi.mock('./warehouse', async (importOriginal) => {
  const real = await importOriginal<typeof import('./warehouse')>();
  return { ...real, forcedWarehouseId: forced };
});

import {
  forcedWarehouseForPage,
  NO_WAREHOUSE_PAGE_MESSAGE,
  WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE,
} from './page-warehouse';
import { ForbiddenError, WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE } from './warehouse';

beforeEach(() => {
  forced.mockReset();
});

describe('forcedWarehouseForPage', () => {
  it('passes the forced warehouse through, and asks for the marked refusal', async () => {
    forced.mockResolvedValueOnce('wh-1');
    expect(await forcedWarehouseForPage()).toEqual({ blocked: false, forced: 'wh-1' });
    expect(forced).toHaveBeenCalledWith(undefined, { retryableWhenUnreadable: true });
  });

  it('passes null through for anyone not narrowed to one warehouse', async () => {
    forced.mockResolvedValueOnce(null);
    expect(await forcedWarehouseForPage()).toEqual({ blocked: false, forced: null });
  });

  it('a staff member with no warehouse gets the no-warehouse sentence', async () => {
    forced.mockRejectedValueOnce(new ForbiddenError('User has no warehouse assignment.'));
    expect(await forcedWarehouseForPage()).toEqual({
      blocked: true,
      reason: 'none',
      message: NO_WAREHOUSE_PAGE_MESSAGE,
    });
    expect(NO_WAREHOUSE_PAGE_MESSAGE).toBe(
      'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
    );
  });

  it('a failed access read gets the could-not-check sentence', async () => {
    forced.mockRejectedValueOnce(
      new ForbiddenError(WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE, { accessUnreadable: true }),
    );
    expect(await forcedWarehouseForPage()).toEqual({
      blocked: true,
      reason: 'unreadable',
      message: WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE,
    });
    expect(WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE).toBe(
      "We couldn't check your warehouse access. Try again in a moment.",
    );
  });

  it('any other failure still throws', async () => {
    const boom = new Error('network');
    forced.mockRejectedValueOnce(boom);
    await expect(forcedWarehouseForPage()).rejects.toBe(boom);
  });
});
