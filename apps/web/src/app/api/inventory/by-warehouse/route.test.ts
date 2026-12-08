import { ROLE_PERMISSIONS, type ModuleId, type Permission, type Role } from '@stockpilot/core';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { InventoryService } from '@/server/services/inventory';
import { ItemImagesService } from '@/server/services/item-images';

import { GET } from './route';

/**
 * GET /api/inventory/by-warehouse asks items:read, the permission the Items
 * page asks: a member without it gets the 403 the app's routes give for a
 * missing permission, and nothing is read. Every default role holds it.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/services/inventory', () => ({ InventoryService: vi.fn() }));
vi.mock('@/server/services/item-images', () => ({ ItemImagesService: vi.fn() }));

const WAREHOUSE_ID = '11111111-1111-4111-8111-111111111111';
const ROLES: Role[] = ['owner', 'admin', 'manager', 'staff', 'viewer'];

const list = vi.fn();
const primaryImagesForItems = vi.fn();

function ctxFor(role: Role, permissions: Iterable<Permission>) {
  return {
    organizationId: 'org-1',
    userId: 'user-1',
    role,
    permissions: new Set<Permission>(permissions),
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(),
  };
}

const without = (role: Role, permission: Permission) =>
  ROLE_PERMISSIONS[role].filter((p) => p !== permission);

const request = () =>
  new NextRequest(`http://localhost/api/inventory/by-warehouse?warehouseId=${WAREHOUSE_ID}`);

beforeEach(() => {
  vi.clearAllMocks();
  list.mockResolvedValue({
    items: [{ id: 'item-1', sku: 'SAMPLE-1', name: 'Sample kettle', quantity_on_hand: 4 }],
    total: 1,
  });
  primaryImagesForItems.mockResolvedValue(new Map<string, string>());
  vi.mocked(InventoryService).mockImplementation(function () {
    return { list } as never;
  });
  vi.mocked(ItemImagesService).mockImplementation(function () {
    return { primaryImagesForItems } as never;
  });
});

describe('GET /api/inventory/by-warehouse', () => {
  it.each(ROLES.filter((r) => r !== 'owner'))(
    'a %s without items:read is refused, and nothing is read',
    async (role) => {
      vi.mocked(withApiContext).mockResolvedValueOnce(
        ctxFor(role, without(role, 'items:read')) as never,
      );

      const res = await GET(request());

      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
      expect(InventoryService).not.toHaveBeenCalled();
      expect(ItemImagesService).not.toHaveBeenCalled();
    },
  );

  it.each(ROLES)('a %s with the role defaults gets the list, as before', async (role) => {
    vi.mocked(withApiContext).mockResolvedValueOnce(ctxFor(role, ROLE_PERMISSIONS[role]) as never);

    const res = await GET(request());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: [
        { id: 'item-1', sku: 'SAMPLE-1', name: 'Sample kettle', quantityOnHand: 4, imageUrl: null },
      ],
      nextCursor: null,
      total: 1,
    });
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId: WAREHOUSE_ID, status: 'active' }),
    );
  });

  it('a signed-out request keeps its 401', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);

    const res = await GET(request());

    expect(res.status).toBe(401);
    expect(InventoryService).not.toHaveBeenCalled();
  });
});
