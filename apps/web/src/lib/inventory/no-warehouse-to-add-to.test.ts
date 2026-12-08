import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requireOrgContext: vi.fn(),
  forcedWarehouseForPage: vi.fn(),
}));

vi.mock('@/lib/auth/session', () => ({ requireOrgContext: h.requireOrgContext }));
vi.mock('@/lib/auth/page-warehouse', () => ({
  forcedWarehouseForPage: h.forcedWarehouseForPage,
}));

import { hasNoWarehouseToAddTo } from './no-warehouse-to-add-to';

const CTX = { organizationId: 'org-1', userId: 'u1', role: 'staff' };

beforeEach(() => {
  vi.clearAllMocks();
  h.requireOrgContext.mockResolvedValue(CTX);
});

describe('hasNoWarehouseToAddTo', () => {
  it('is true for a staff member the warehouse check answers as having none', async () => {
    h.forcedWarehouseForPage.mockResolvedValue({ blocked: true, reason: 'none', message: 'x' });
    expect(await hasNoWarehouseToAddTo()).toBe(true);
    expect(h.forcedWarehouseForPage).toHaveBeenCalledWith(CTX);
  });

  it('is false when the access read failed (the pages behind the buttons say so)', async () => {
    h.forcedWarehouseForPage.mockResolvedValue({
      blocked: true,
      reason: 'unreadable',
      message: 'x',
    });
    expect(await hasNoWarehouseToAddTo()).toBe(false);
  });

  it('is false for anyone with a warehouse or not narrowed to one', async () => {
    h.forcedWarehouseForPage.mockResolvedValue({ blocked: false, forced: 'wh-1' });
    expect(await hasNoWarehouseToAddTo()).toBe(false);
    h.forcedWarehouseForPage.mockResolvedValue({ blocked: false, forced: null });
    expect(await hasNoWarehouseToAddTo()).toBe(false);
  });

  it('is false when the check itself throws', async () => {
    h.forcedWarehouseForPage.mockRejectedValue(new Error('down'));
    expect(await hasNoWarehouseToAddTo()).toBe(false);
  });

  it('lets the member context redirect through, and reads nothing for it', async () => {
    h.requireOrgContext.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(hasNoWarehouseToAddTo()).rejects.toThrow('NEXT_REDIRECT');
    expect(h.forcedWarehouseForPage).not.toHaveBeenCalled();
  });
});
