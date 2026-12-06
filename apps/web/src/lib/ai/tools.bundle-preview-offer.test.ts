import { describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type Permission } from '@stockpilot/core';

import type { ServiceContext } from '@/server/services/context';

/**
 * B158 (s): previewBundleDistribution ends by sending the person to the kit's
 * page to hand the kits out, which only a manager or above who holds
 * bundles:distribute may do (canDistributeBundles, the kit page's own rule).
 * It is offered to the assistant only for such a member: left out of the tool
 * list otherwise, and refused as an unknown tool if it is asked for anyway.
 * The mocks are tools.export-permission.test.ts's.
 */

const inventoryListMock = vi.fn();

vi.mock('@/server/services/inventory', () => ({
  InventoryService: class {
    list(...args: unknown[]) {
      return inventoryListMock(...args);
    }
  },
}));
vi.mock('@/server/services/movements', () => ({
  MovementsService: class {},
  getDashboardActions: vi.fn(),
  getDashboardSummary: vi.fn(),
  getLowStockItems: vi.fn(),
}));
vi.mock('@/server/services/categories', () => ({ CategoriesService: class {} }));
vi.mock('@/server/services/suppliers', () => ({ SuppliersService: class {} }));
vi.mock('@/server/services/warehouses', () => ({ WarehousesService: class {} }));
vi.mock('@/server/services/order-requests', () => ({ OrderRequestsService: class {} }));
vi.mock('@/server/services/purchase-orders', () => ({ PurchaseOrdersService: class {} }));
vi.mock('@/server/services/bundles', () => ({ BundlesService: class {} }));
vi.mock('@/server/services/books-import', () => ({ BooksImportService: class {} }));
vi.mock('@/server/services/forecasting', () => ({
  getItemVelocity: vi.fn(),
  suggestReorderPoint: vi.fn(),
}));
vi.mock('@/lib/books/lookup', () => ({ lookupIsbn: vi.fn() }));
vi.mock('@/lib/env', () => ({
  env: {
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-2.0-flash',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: 'claude-haiku-4-5',
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.test',
    NEXT_PUBLIC_APP_URL: 'https://app.stockpilot.test',
  },
}));

import { offeredTool, toolDeclarations } from './tools';

type Role = ServiceContext['role'];

function ctxFor(role: Role, revoke: Permission[] = []): ServiceContext {
  return {
    organizationId: 'org-test',
    userId: 'user-test',
    role,
    permissions: effectivePermissions(
      role,
      revoke.map((permission) => ({ permission, granted: false })),
    ),
  } as unknown as ServiceContext;
}

const names = (ctx: ServiceContext) => toolDeclarations(ctx).map((d) => d.name);

describe('previewBundleDistribution is offered only to a member who may hand kits out', () => {
  it.each(['owner', 'admin', 'manager'] as const)('a %s is offered it', (role) => {
    expect(names(ctxFor(role))).toContain('previewBundleDistribution');
    expect(offeredTool('previewBundleDistribution', ctxFor(role))).toBeDefined();
  });

  it.each(['staff', 'viewer'] as const)('a %s is not offered it, and a call is unknown', (role) => {
    const ctx = ctxFor(role);
    expect(names(ctx)).not.toContain('previewBundleDistribution');
    expect(offeredTool('previewBundleDistribution', ctx)).toBeUndefined();
    // The rest of the list is unchanged.
    expect(names(ctx)).toContain('listBundles');
  });

  it('a manager whose bundles:distribute was revoked is not offered it', () => {
    const ctx = ctxFor('manager', ['bundles:distribute']);
    expect(names(ctx)).not.toContain('previewBundleDistribution');
    expect(offeredTool('previewBundleDistribution', ctx)).toBeUndefined();
  });

  it('every other tool is offered as before', () => {
    expect(offeredTool('listBundles', ctxFor('staff'))).toBeDefined();
    expect(offeredTool('noSuchTool', ctxFor('owner'))).toBeUndefined();
  });
});
